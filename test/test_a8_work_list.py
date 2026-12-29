# -*- coding: utf-8 -*-
"""a8-work-list.py 单元测试（不访问网络，注入假 client 和 form_fetcher）"""

import importlib.util
import os
import unittest

BASE_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


def load_module(name, rel_path):
    spec = importlib.util.spec_from_file_location(name, os.path.join(BASE_DIR, rel_path))
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


a8wl = load_module('a8_work_list', 'scripts/a8-work-list.py')


def make_field_info(fields):
    fi = {}
    for i, (label, show, value, input_type) in enumerate(fields):
        fi[f'field{i:04d}'] = {
            'display': label,
            'showValue': show,
            'value': value if value is not None else show,
            'inputType': input_type,
        }
    return {'formmain': {'fieldInfo': fi}}


def make_form_payload(fields, user_name='周兴杰'):
    return {
        'tableInfo': make_field_info(fields),
        'user': {'name': user_name},
    }


class ExtractFieldsTest(unittest.TestCase):
    def test_defect_fields_mapped_by_display_name(self):
        fields = [
            ('缺陷问题单号', 'QXWT-CX-2026122800103', None, 'text'),
            ('运维工单号', 'YWGD-CX-2026122800103', None, 'text'),
            ('工单标题', '财政项目保存校验问题', None, 'text'),
            ('项目名称', '民政职业大学项目', None, 'text'),
            ('提出人', '胡天', None, 'member'),
            ('提出日期', '2026-12-28 15:02', '2026-12-28 15:02:00.0', 'datetime'),
            ('计划完成时间', '2026-12-31', 'Thu Dec 31 00:00:00 CST 2026', 'date'),
            ('紧急程度', '高', '12345', 'select'),
            ('当前节点状态', '支持验证中', '6789', 'select'),
            ('开发人员', '周兴杰', '111', 'multimember'),
            ('开发备注', '已定位', None, 'textarea'),
        ]
        item = {'affairId': 'A1', 'subject': '运维工单-缺陷管理---QXWT-CX-2026122800103', 'dealTime': '2026-12-28 17:00'}
        rec = a8wl.extract_fields_from_form(make_form_payload(fields), item, 'done')

        self.assertEqual(rec['kind'], 'defect')
        self.assertEqual(rec['ticketNo'], 'QXWT-CX-2026122800103')
        self.assertEqual(rec['projectName'], '民政职业大学项目')
        self.assertEqual(rec['title'], '财政项目保存校验问题')
        self.assertEqual(rec['proposer'], '胡天')
        self.assertEqual(rec['proposeTime'], '2026-12-28 15:02')
        self.assertEqual(rec['planFinishTime'], '2026-12-31')
        self.assertEqual(rec['demandLevel'], '高')
        self.assertEqual(rec['status'], '支持验证中')
        self.assertEqual(rec['solver'], '周兴杰')
        self.assertEqual(rec['remark'], '已定位')
        self.assertTrue(rec['formLoaded'])

    def test_demand_fields_use_dev_ticket_no_and_level(self):
        fields = [
            ('开发需求单号', 'KFXQ-CX-2026120100001', None, 'text'),
            ('运维工单号', 'YWGD-CX-2026120100001', None, 'text'),
            ('工单标题', '支出台账增加自定义字段', None, 'text'),
            ('项目名称', '国家体育总局项目', None, 'text'),
            ('提出人', '石廷廷', None, 'member'),
            ('提出日期', '2026-12-01 09:00', None, 'datetime'),
            ('计划完成时间', '2026-12-20', None, 'date'),
            ('紧急程度', '中', '222', 'select'),
        ]
        item = {'affairId': 'A2', 'subject': '运维工单-开发需求--KFXQ-CX-2026120100001', 'receiveTime': '2026-12-02 10:00'}
        rec = a8wl.extract_fields_from_form(make_form_payload(fields), item, 'pending')

        self.assertEqual(rec['kind'], 'demand')
        self.assertEqual(rec['ticketNo'], 'KFXQ-CX-2026120100001')
        self.assertEqual(rec['demandLevel'], '中')
        self.assertEqual(rec['solver'], '周兴杰')
        self.assertEqual(rec['riskWarning'], '')
        self.assertEqual(rec['status'], '')

    def test_fallback_to_list_subject_when_form_missing(self):
        item = {
            'affairId': 'A3',
            'subject': '运维工单-缺陷管理---QXWT-CX-2026122800999-项目：西安某大学项目-【紧急】导出报错-产品：预算绩效',
            'affairNodeName': '开发人员开发中',
            'receiveTime': '2026-12-28 11:00',
        }
        rec = a8wl.extract_fields_from_form(None, item, 'pending')
        self.assertEqual(rec['ticketNo'], 'QXWT-CX-2026122800999')
        self.assertEqual(rec['kind'], 'defect')
        self.assertEqual(rec['projectName'], '西安某大学项目')
        self.assertEqual(rec['title'], '【紧急】导出报错')
        self.assertFalse(rec['formLoaded'])


class FakeClient:
    def __init__(self, pending_pages, done_pages):
        self.pending_pages = pending_pages
        self.done_pages = done_pages
        self.username = '1003854'
        self.base_url = 'http://test'
        self.pending_calls = 0
        self.done_calls = 0

    def get_pending_list(self, page=1, rows=100):
        self.pending_calls += 1
        return self.pending_pages[page - 1] if page <= len(self.pending_pages) else []

    def get_done_list(self, page=1, rows=50):
        self.done_calls += 1
        return self.done_pages[page - 1] if page <= len(self.done_pages) else []


class BuildReportTest(unittest.TestCase):
    def test_pagination_dedup_and_done_time_filter(self):
        pending_p1 = [
            {'affairId': 'P1', 'subject': '运维工单-缺陷管理---QXWT-CX-2026122800001-项目：甲-标题A-产品：p', 'receiveTime': '2026-12-28 09:00'},
            {'affairId': 'P2', 'subject': '工时报告-某项目-无-周兴杰-2026-12-29', 'receiveTime': '2026-12-29 09:00'},
        ]
        # 第2页与第1页重复（服务端忽略 page 参数时也能去重停止）
        pending_pages = [pending_p1, pending_p1]

        done_p1 = [
            {'affairId': 'D1', 'subject': '运维工单-开发需求--KFXQ-CX-202612200001--项目：乙-需求标题-产品：p', 'dealTime': '2026-12-28 16:00'},
            {'affairId': 'D2', 'subject': '运维工单-缺陷管理---QXWT-CX-202612200002-项目：丙-缺陷标题-产品：p', 'dealTime': '2026-11-30 10:00'},
        ]
        done_pages = [done_p1]

        client = FakeClient(pending_pages, done_pages)

        def fake_form(affair_id, open_from):
            return make_form_payload([('工单标题', f'标题-{affair_id}', None, 'text')])

        params = {'startTime': '2026-12-28 00:00:00', 'endTime': '2026-12-28 23:59:59'}
        res = a8wl.build_work_order_report(client, params, form_fetcher=fake_form)

        self.assertTrue(res['success'])
        self.assertEqual(len(res['pending']), 1)
        self.assertEqual(res['pending'][0]['affairId'], 'P1')
        self.assertEqual(len(res['done']), 1)
        self.assertEqual(res['done'][0]['affairId'], 'D1')
        self.assertEqual(res['done'][0]['title'], '标题-D1')
        # 已办第1页最早 dealTime 已早于 startTime，不再拉第2页
        self.assertEqual(client.done_calls, 1)

    def test_end_time_excludes_future_deal_time(self):
        done_pages = [[
            {'affairId': 'D9', 'subject': '运维工单-缺陷管理---QXWT-CX-202612290001-项目：甲-标题-产品：p', 'dealTime': '2026-12-29 09:32'},
        ]]
        client = FakeClient([[]], done_pages)
        res = a8wl.build_work_order_report(
            client,
            {'startTime': '2026-12-28 00:00:00', 'endTime': '2026-12-28 23:59:59'},
            form_fetcher=lambda aid, of: None,
        )
        self.assertEqual(len(res['done']), 0)


if __name__ == '__main__':
    unittest.main()
