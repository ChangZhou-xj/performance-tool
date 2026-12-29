'use strict';

const { execFileSync } = require('child_process');
const path = require('path');
const fs = require('fs');
const os = require('os');

/**
 * A8 工单查询服务
 * 通过 Python requests 脚本与 A8 系统交互，提取工单流程和处理人信息（纯 HTTP 版本）
 */

const A8_BASE_URL = process.env.A8_BASE_URL || 'http://120.35.0.67:28101/';
const A8_LOGIN_URL = process.env.A8_LOGIN_URL || 'http://120.35.0.67:28101/seeyon/main.do?method=main';
const A8_USERNAME = process.env.A8_USERNAME || '1003854';
const A8_PASSWORD = process.env.A8_PASSWORD || 'zxjqwe@621';

// Python 脚本路径
const SCRIPT_DIR = path.join(__dirname, '..', 'scripts');

/**
 * 拆分带参数的解释器命令（如 'py -3.14' 或 '"C:\\Python314\\python.exe" -B'），支持引号
 */
function splitCommand(cmdStr) {
  const tokens = String(cmdStr || '').match(/"[^"]*"|'[^']*'|[^\s]+/g) || [];
  return tokens.map((t) => t.replace(/^(['"])(.*)\1$/, '$2')).filter(Boolean);
}

function getPythonInvocation() {
  const custom = (process.env.A8_PYTHON || '').trim();
  const parts = custom ? splitCommand(custom) : ['python3'];
  return { command: parts[0], args: parts.slice(1) };
}

function parseResultLines(stdout, prefix = 'RESULT:') {
  return String(stdout || '')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.startsWith(prefix))
    .map((line) => {
      try {
        return JSON.parse(line.slice(prefix.length).trim());
      } catch (_) {
        return null;
      }
    })
    .filter(Boolean);
}

/**
 * 批量查询多个工单的处理人信息
 * 使用纯 HTTP API 调用，无需 Playwright 浏览器
 * @param {string[]} ticketNos - 工单编号列表
 * @param {Function} [onProgress] - 进度回调 (current, total, ticketNo)
 * @returns {Promise<Map<string, object>>} ticketNo -> 工单信息的映射
 */
async function batchQueryWorkorders(ticketNos, onProgress) {
  // 过滤出有效的 A8 单号
  const validTicketNos = ticketNos.filter((no) => no && no.match(/^(KFXQ|QXWT)-CX-\d+$/));
  const uniqueTicketNos = [...new Set(validTicketNos)];

  if (uniqueTicketNos.length === 0) {
    return new Map();
  }

  const scriptPath = path.join(SCRIPT_DIR, 'a8-batch-query-api.py');
  const args = JSON.stringify({
    ticketNos: uniqueTicketNos,
    baseUrl: A8_BASE_URL,
    loginUrl: A8_LOGIN_URL,
    username: A8_USERNAME,
    password: A8_PASSWORD,
  });

  try {
    // Windows 上单引号不可靠，通过临时文件传递 JSON 参数
    const tmpFile = path.join(os.tmpdir(), `a8-query-${Date.now()}-${process.pid}.json`);
    fs.writeFileSync(tmpFile, args, 'utf-8');
    let result;
    try {
      const py = getPythonInvocation();
      result = execFileSync(py.command, [...py.args, scriptPath, '--file', tmpFile], {
        timeout: 300000, // 5分钟超时
        encoding: 'utf-8',
        maxBuffer: 50 * 1024 * 1024,
      });
    } finally {
      try { fs.unlinkSync(tmpFile); } catch (_) {}
    }

    const resultMap = new Map();
    for (const data of parseResultLines(result)) {
      if (data.ticketNo) {
        // 新版 a8-batch-query-api.py 直接在根级别输出 developer/currentHandler
        const info = {
          developer: data.developer || data.info?.developer || null,
          currentHandler: data.currentHandler || data.info?.currentHandler || null,
          supportStaff: data.supportStaff || null,
        };
        resultMap.set(data.ticketNo, info);
        if (onProgress) {
          onProgress(resultMap.size, uniqueTicketNos.length, data.ticketNo);
        }
      }
    }

    return resultMap;
  } catch (err) {
    console.warn(`⚠️ A8 批量查询失败: ${err.message}`);
    return new Map();
  }
}

/**
 * 格式化处理人信息为简短文本
 * 只展示开发人员和当前处理人，用（）包括
 * @param {object} info - 工单信息
 * @returns {string} 如 "（开发人员：张三）（当前处理人：李四）"
 */
function formatHandlerInfo(info) {
  if (!info) return '';

  if (info.currentHandler) {
    return `（当前处理人：${info.currentHandler}）`;
  }

  return '';
}

/**
 * 抓包模式：登录 A8 并打开一个工单，记录所有 HTTP 请求
 * @param {string} ticketNo - 要抓包的工单号
 * @returns {Promise<Array>} 网络请求日志
 */
async function captureA8Requests(ticketNo) {
  // 抓包模式仅 Playwright 版本支持，HTTP 版本返回空
  // 如需抓包，临时切换回 a8-batch-query.py
  console.warn('⚠️ 抓包模式需要 Playwright 版本 (a8-batch-query.py)，当前使用 HTTP 版本');
  return [];
}

/**
 * 拉取当前 A8 待办列表 + 指定时间范围内的已办列表（含表单字段详情）
 *
 * @param {Object} options
 * @param {string} options.startTime 已办过滤起始时间，如 '2026-12-01 00:00:00'
 * @param {string} [options.endTime] 已办过滤截止时间，如 '2026-12-31 23:59:59'
 * @param {number} [options.pageSize=200] 已办每页条数
 * @param {number} [options.maxPages=10] 最大分页数
 * @param {number} [options.concurrency=6] 详情并发数
 * @param {number} [options.timeout=180000] 子进程超时（毫秒）
 * @param {Function} [options.execFileSyncFn] 可注入的子进程执行函数（测试用）
 * @returns {Promise<{success:boolean, user?:object, pending:Array, done:Array}>}
 */
async function fetchWorkOrderList(options = {}) {
  const baseUrl = (options.baseUrl || process.env.A8_BASE_URL || A8_BASE_URL).replace(/\/+$/, '');
  const loginUrl = options.loginUrl || process.env.A8_LOGIN_URL || A8_LOGIN_URL || `${baseUrl}/seeyon/main.do?method=main`;
  const username = options.username || process.env.A8_USERNAME || A8_USERNAME;
  const password = options.password !== undefined ? options.password : (process.env.A8_PASSWORD || A8_PASSWORD);

  if (!username || !password) {
    throw new Error('缺少 A8 账号或密码配置（请检查 A8_USERNAME / A8_PASSWORD）');
  }

  const params = {
    baseUrl,
    loginUrl,
    username,
    password,
    startTime: options.startTime || '',
    endTime: options.endTime || '',
    pageSize: options.pageSize || 200,
    maxPages: options.maxPages || 10,
    concurrency: options.concurrency || 6,
  };

  const scriptPath = path.join(SCRIPT_DIR, 'a8-work-list.py');
  const tmpFile = path.join(os.tmpdir(), `a8-work-list-${Date.now()}-${process.pid}.json`);
  const runner = options.execFileSyncFn || execFileSync;

  try {
    fs.writeFileSync(tmpFile, JSON.stringify(params), 'utf-8');
    const py = options.pythonCmd
      ? { command: splitCommand(options.pythonCmd)[0], args: splitCommand(options.pythonCmd).slice(1) }
      : getPythonInvocation();

    let stdout;
    try {
      stdout = runner(py.command, [...py.args, scriptPath, '--file', tmpFile], {
        timeout: options.timeout || 180000,
        encoding: 'utf-8',
        maxBuffer: 50 * 1024 * 1024,
        windowsHide: true,
      });
    } catch (err) {
      const stderr = err.stderr ? String(err.stderr) : '';
      const detail = stderr ? `${err.message} | ${stderr.slice(-500)}` : err.message;
      throw new Error(`A8 已办/待办查询子进程失败: ${detail}`);
    }

    const results = parseResultLines(stdout);
    const data = results.length > 0 ? results[results.length - 1] : null;
    if (!data) {
      throw new Error(`A8 已办/待办查询未返回 RESULT 结果: ${String(stdout || '').slice(0, 300)}`);
    }
    if (!data.success) {
      throw new Error(data.error || 'A8 已办/待办查询失败');
    }
    return {
      success: true,
      user: data.user || {},
      pending: Array.isArray(data.pending) ? data.pending : [],
      done: Array.isArray(data.done) ? data.done : [],
    };
  } finally {
    try { fs.unlinkSync(tmpFile); } catch (_) {}
  }
}

module.exports = {
  batchQueryWorkorders,
  fetchWorkOrderList,
  formatHandlerInfo,
  captureA8Requests,
  splitCommand,
};