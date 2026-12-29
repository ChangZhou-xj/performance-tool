#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
A8 已办 / 待办工单列表抓取脚本（纯 HTTP）

数据源：
  - 待办：GET /seeyon/collaboration/collaboration.do?method=listPending（取当前全部待办工单）
  - 已办：GET /seeyon/collaboration/collaboration.do?method=listDone（按 dealTime 落在 [startTime, endTime] 过滤）
  - 详情：summary 页提取 CAP4 iframe 参数 → POST /seeyon/rest/cap4/form/createOrEdit
          从 tableInfo.formmain.fieldInfo 按字段中文名提取值

输出：
  RESULT:{"success": true, "user": {...}, "pending": [...], "done": [...]}

用法：
  python3 scripts/a8-work-list.py --file params.json
  python3 scripts/a8-work-list.py '{"loginUrl":"...","username":"...","password":"...","startTime":"2026-12-01 00:00:00","endTime":"2026-12-29 23:59:59"}'
"""

import os
import re
import sys
import json
import threading
import importlib.util
from concurrent.futures import ThreadPoolExecutor, as_completed
from urllib.parse import urlparse, parse_qs

if sys.platform == 'win32' and hasattr(sys.stdout, 'reconfigure'):
    sys.stdout.reconfigure(encoding='utf-8')
    sys.stderr.reconfigure(encoding='utf-8')

SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))


def _load_base_module():
    spec = importlib.util.spec_from_file_location(
        'a8_batch_query_api',
        os.path.join(SCRIPT_DIR, 'a8-batch-query-api.py'),
    )
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


_base = _load_base_module()
A8APIClient = _base.A8APIClient
requests = _base.requests

TICKET_RE = re.compile(r'([A-Z]{2,8}-[A-Z]{1,5}-\d{6,})')


def log(msg):
    print(f'INFO: {msg}', file=sys.stderr, flush=True)


def norm_time(value):
    """把日期时间字符串规范为 'YYYY-MM-DD HH:MM:SS' 便于字典序比较；无法解析返回 ''"""
    if value is None:
        return ''
    s = str(value).strip()
    m = re.search(r'(\d{4})-(\d{1,2})-(\d{1,2})(?:[ T](\d{1,2}):(\d{1,2})(?::(\d{1,2}))?)?', s)
    if m:
        y, mo, d = int(m.group(1)), int(m.group(2)), int(m.group(3))
        h = int(m.group(4) or 0)
        mi = int(m.group(5) or 0)
        se = int(m.group(6) or 0)
        return f'{y:04d}-{mo:02d}-{d:02d} {h:02d}:{mi:02d}:{se:02d}'
    # 兼容表单原始 Java Date 字符串（优先使用 showValue，一般不会走到这里）
    m2 = re.search(r'CST\s+(\d{4})', s)
    if m2:
        return s
    return ''


def display_time(value):
    """展示用时间：'YYYY-MM-DD HH:MM'（无时间部分则只保留日期）"""
    s = str(value or '').strip()
    if not s:
        return ''
    m = re.match(r'(\d{4}-\d{1,2}-\d{1,2})(?:[ T](\d{1,2}:\d{2}))?', s)
    if not m:
        return s
    date_part = '-'.join(p.zfill(2) for p in m.group(1).split('-'))
    return f'{date_part} {m.group(2)}' if m.group(2) else date_part


def is_workorder_item(item):
    subject = str(item.get('subject') or '')
    return '运维工单' in subject or bool(TICKET_RE.search(subject))


def get_field(field_info, *labels):
    """按字段 display 名称取值：优先 showValue，文本类字段可回退 value"""
    for label in labels:
        for f in field_info.values():
            if f.get('display') != label:
                continue
            sv = str(f.get('showValue') or '').strip()
            if sv:
                return sv
            input_type = str(f.get('inputType') or '')
            raw = str(f.get('value') or '').strip()
            if raw and ('text' in input_type.lower() or input_type == ''):
                return raw
    return ''


def parse_subject_parts(subject, project_name=''):
    """从运维工单标题兜底解析项目名、工单标题、单号"""
    ticket_match = TICKET_RE.search(subject or '')
    ticket_no = ticket_match.group(1) if ticket_match else ''

    proj = project_name
    title = ''
    if not proj:
        pm = re.search(r'项目：([^-]+)', subject)
        if pm:
            proj = pm.group(1).strip()

    # 优先用已知项目名切出标题
    if proj:
        marker = f'项目：{proj}-'
        idx = subject.find(marker)
        if idx != -1:
            rest = subject[idx + len(marker):]
            pidx = rest.rfind('-产品：')
            title = rest[:pidx] if pidx != -1 else rest
            title = title.strip('-').strip()

    if not title:
        m = re.search(r'项目：[^-]+-(.*?)-产品：', subject)
        if m:
            title = m.group(1).strip()

    return proj, title, ticket_no


def classify_kind(ticket_no, subject, field_info):
    """返回 'demand'（需求）或 'defect'（缺陷）"""
    req_no = get_field(field_info, '开发需求单号') if field_info else ''
    def_no = get_field(field_info, '缺陷问题单号') if field_info else ''
    if req_no:
        return 'demand'
    if def_no:
        return 'defect'
    no = ticket_no or ''
    if no.startswith('KFXQ'):
        return 'demand'
    if no.startswith('QXWT'):
        return 'defect'
    if '-开发需求' in subject or '需求' in subject:
        return 'demand'
    return 'defect'


def extract_fields_from_form(form_payload, list_item, source):
    """把 createOrEdit 返回的 data.data 负载与列表项合并为报告条目"""
    form_payload = form_payload or {}
    table_info = form_payload.get('tableInfo') or {}
    field_info = {}
    if isinstance(table_info, dict):
        for t in table_info.values():
            if isinstance(t, dict) and isinstance(t.get('fieldInfo'), dict):
                field_info.update(t['fieldInfo'])

    user = form_payload.get('user') or {}
    current_user_name = user.get('name') or ''

    subject = str(list_item.get('subject') or '')
    ticket_no = (
        get_field(field_info, '缺陷问题单号')
        or get_field(field_info, '开发需求单号')
        or get_field(field_info, '运维工单号')
    )
    project_name = get_field(field_info, '项目名称')
    proj_fallback, title_fallback, ticket_fallback = parse_subject_parts(subject, project_name)
    if not ticket_no or ticket_no.startswith('YWGD'):
        # 展示列使用 KFXQ/QXWT 业务单号，而非 YWGD 运维流水号
        ticket_no = ticket_fallback or (get_field(field_info, '开发需求单号')) or ticket_no

    title = get_field(field_info, '工单标题') or title_fallback or subject
    project_name = project_name or proj_fallback
    proposer = get_field(field_info, '提出人')
    propose_time = display_time(get_field(field_info, '提出日期'))
    plan_finish_time = display_time(get_field(field_info, '计划完成时间', '希望完成时间'))
    demand_level = get_field(field_info, '需求等级', '紧急程度')
    risk_warning = get_field(field_info, '风险预警', '风险等级')
    solver = get_field(field_info, '开发人员') or current_user_name
    status = get_field(field_info, '当前节点状态') or str(list_item.get('affairNodeName') or '')
    remark = get_field(field_info, '开发备注', '备注')

    return {
        'affairId': str(list_item.get('affairId') or ''),
        'source': source,
        'kind': classify_kind(ticket_no, subject, field_info),
        'ticketNo': ticket_no,
        'projectName': project_name,
        'productName': get_field(field_info, '产品名称', '二级产线'),
        'title': title,
        'proposer': proposer,
        'proposeTime': propose_time,
        'proposeDate': propose_time[:10] if propose_time else '',
        'planFinishTime': plan_finish_time,
        'demandLevel': demand_level,
        'riskWarning': risk_warning,
        'solver': solver,
        'status': status,
        'remark': remark,
        'supportStaff': get_field(field_info, '支持人员'),
        'receiveTime': display_time(list_item.get('receiveTime')),
        'dealTime': display_time(list_item.get('dealTime')),
        'dealTimeFull': norm_time(list_item.get('dealTime')),
        'affairNodeName': list_item.get('affairNodeName') or '',
        'formLoaded': bool(field_info),
        'subject': subject,
    }


def _item_key(item):
    return str(item.get('affairId') or item.get('workitemId') or item.get('subject'))


def collect_list_pages(fetch_page, source, page_size=200, max_pages=10, stop_before=''):
    """分页拉取并按 affairId 去重；遇到空页/无新增页停止。已办可按 dealTime 早于 stop_before 提前停止。"""
    result = []
    seen = set()
    for page in range(1, max_pages + 1):
        items = fetch_page(page, page_size) or []
        new_items = []
        page_deal_times = []
        for it in items:
            k = _item_key(it)
            if k in seen:
                continue
            seen.add(k)
            new_items.append(it)
            if source == 'done':
                dt = norm_time(it.get('dealTime'))
                if dt:
                    page_deal_times.append(dt)
        result.extend(new_items)
        log(f'{source} 第 {page} 页：本页 {len(items)} 条，新增 {len(new_items)} 条')
        if not items or not new_items:
            break
        if source == 'done' and stop_before and page_deal_times and min(page_deal_times) < stop_before:
            break
    return result


def fetch_form_payload_http(client, affair_id, open_from, session=None):
    """HTTP 获取指定工单表单数据（summary → cap4 iframe 参数 → createOrEdit）"""
    sess = session or client.session
    resp = sess.get(
        f'{client.base_url}/seeyon/collaboration/collaboration.do?method=summary',
        params={'openFrom': open_from, 'affairId': affair_id, 'showTab': 'true'},
        timeout=30,
    )
    if resp.status_code != 200:
        raise RuntimeError(f'summary HTTP {resp.status_code}')
    srcs = [u for u in re.findall(r'<iframe[^>]+src=["\']([^"\']+)["\']', resp.text) if 'cap4' in u]
    if not srcs:
        raise RuntimeError('summary 中未找到 cap4 表单 iframe')
    params = {k: v[0] for k, v in parse_qs(urlparse(srcs[0]).query).items()}
    params['operateType'] = '2'
    params['forceDb'] = True
    r = sess.post(
        f'{client.base_url}/seeyon/rest/cap4/form/createOrEdit',
        json=params,
        timeout=30,
    )
    if r.status_code != 200:
        raise RuntimeError(f'createOrEdit HTTP {r.status_code}')
    body = r.json()
    return ((body.get('data') or {}).get('data')) or {}


def build_work_order_report(client, params, form_fetcher=None):
    """核心流程（client 与 form_fetcher 可注入以便测试）"""
    page_size = int(params.get('pageSize') or 200)
    pending_page_size = min(page_size, 100)
    max_pages = int(params.get('maxPages') or 10)
    start_time = norm_time(params.get('startTime'))
    end_time = norm_time(params.get('endTime'))

    pending_raw = collect_list_pages(
        lambda p, size: client.get_pending_list(page=p, rows=size),
        'pending',
        page_size=pending_page_size,
        max_pages=max_pages,
    )
    pending_raw = [it for it in pending_raw if is_workorder_item(it)]

    done_raw = collect_list_pages(
        lambda p, size: client.get_done_list(page=p, rows=size),
        'done',
        page_size=page_size,
        max_pages=max_pages,
        stop_before=start_time,
    )
    done_raw = [it for it in done_raw if is_workorder_item(it)]
    done_filtered = []
    for it in done_raw:
        dt = norm_time(it.get('dealTime'))
        if start_time and (not dt or dt < start_time):
            continue
        if end_time and dt and dt > end_time:
            continue
        done_filtered.append(it)

    log(f'过滤后：待办 {len(pending_raw)} 条，已办 {len(done_filtered)} 条（开始并发拉取表单详情）')

    if form_fetcher is None:
        # 为每个线程准备独立 Session 复用登录 Cookie，避免共享 Session 并发安全问题
        thread_local = threading.local()

        def get_thread_session():
            if not hasattr(thread_local, 'session'):
                s = requests.Session()
                s.headers.update(dict(client.session.headers))
                s.cookies.update(client.session.cookies)
                thread_local.session = s
            return thread_local.session

        def form_fetcher(affair_id, open_from):
            return fetch_form_payload_http(client, affair_id, open_from, session=get_thread_session())

    def build_one(it, source):
        open_from = 'listPending' if source == 'pending' else 'listDone'
        affair_id = str(it.get('affairId') or '')
        payload = None
        if affair_id:
            try:
                payload = form_fetcher(affair_id, open_from)
            except Exception as e:
                log(f'WARN: 工单 {it.get("subject", "")[:40]} 表单加载失败，使用列表字段兜底: {e}')
        return extract_fields_from_form(payload, it, source)

    pending_items = []
    done_items = []
    tasks = []
    with ThreadPoolExecutor(max_workers=int(params.get('concurrency') or 6)) as executor:
        future_map = {}
        for it in pending_raw:
            future_map[executor.submit(build_one, it, 'pending')] = ('pending', it)
        for it in done_filtered:
            future_map[executor.submit(build_one, it, 'done')] = ('done', it)
        for fut in as_completed(future_map):
            source, it = future_map[fut]
            try:
                record = fut.result()
            except Exception as e:
                log(f'WARN: 构建条目异常，降级列表字段: {e}')
                record = extract_fields_from_form(None, it, source)
            (pending_items if source == 'pending' else done_items).append(record)

    # 保持原有顺序（按 dealTime / receiveTime 排序稳定可读）
    pending_items.sort(key=lambda x: x.get('receiveTime') or '', reverse=True)
    done_items.sort(key=lambda x: x.get('dealTime') or '', reverse=True)

    user_info = {}
    try:
        user_info = {'username': client.username}
    except Exception:
        pass

    return {
        'success': True,
        'user': user_info,
        'pending': pending_items,
        'done': done_items,
    }


def main():
    if len(sys.argv) < 2:
        print('用法: python3 a8-work-list.py --file params.json 或 \'<JSON>\'', file=sys.stderr)
        sys.exit(1)

    arg = sys.argv[1]
    if arg == '--file':
        with open(sys.argv[2], 'r', encoding='utf-8') as f:
            params = json.load(f)
    else:
        params = json.loads(arg)

    base_url = (params.get('baseUrl') or '').rstrip('/')
    login_url = params.get('loginUrl') or f'{base_url}/seeyon/main.do?method=main'
    if not base_url:
        base_url = re.sub(r'/seeyon.*$', '', login_url.rstrip('/'))

    client = A8APIClient(base_url, login_url, params.get('username') or '', params.get('password') or '')
    if not client.login():
        print('RESULT:' + json.dumps({'success': False, 'error': 'A8 登录失败'}, ensure_ascii=False), flush=True)
        sys.exit(1)

    report = build_work_order_report(client, params)
    print('RESULT:' + json.dumps(report, ensure_ascii=False), flush=True)


if __name__ == '__main__':
    main()
