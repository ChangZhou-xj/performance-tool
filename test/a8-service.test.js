'use strict';

const assert = require('chai').assert;
const fs = require('fs');
const { fetchWorkOrderList, splitCommand } = require('../service/a8-service');

describe('splitCommand()', function () {
  it('解析带参数的解释器命令', function () {
    assert.deepEqual(splitCommand('py -3.14'), ['py', '-3.14']);
    assert.deepEqual(splitCommand('python3'), ['python3']);
    assert.deepEqual(splitCommand('"C:\\Python 3.14\\python.exe" -B'), ['C:\\Python 3.14\\python.exe', '-B']);
  });
});

describe('fetchWorkOrderList()', function () {
  it('通过临时文件传递参数并解析 RESULT JSON，执行后清理临时文件', async function () {
    let capturedCmd = null;
    let capturedArgs = null;
    let tmpFileInRun = null;

    const fakeRunner = (cmd, args) => {
      capturedCmd = cmd;
      capturedArgs = args;
      tmpFileInRun = args[args.length - 1];
      const params = JSON.parse(fs.readFileSync(tmpFileInRun, 'utf-8'));
      assert.equal(params.startTime, '2026-12-01 00:00:00');
      assert.equal(params.endTime, '2026-12-28 23:59:59');
      assert.equal(params.username, 'u1');
      assert.equal(params.password, 'p1');
      return 'INFO: log\nRESULT:' + JSON.stringify({
        success: true,
        user: { username: 'u1' },
        pending: [{ ticketNo: 'QXWT-CX-2026122800001' }],
        done: [],
      }) + '\n';
    };

    const res = await fetchWorkOrderList({
      startTime: '2026-12-01 00:00:00',
      endTime: '2026-12-28 23:59:59',
      username: 'u1',
      password: 'p1',
      baseUrl: 'http://a8.test',
      pythonCmd: 'py -3.14',
      execFileSyncFn: fakeRunner,
    });

    assert.isTrue(res.success);
    assert.lengthOf(res.pending, 1);
    assert.lengthOf(res.done, 0);
    assert.equal(capturedCmd, 'py');
    assert.equal(capturedArgs[0], '-3.14');
    assert.include(capturedArgs[1], 'a8-work-list.py');
    assert.equal(capturedArgs[2], '--file');
    assert.isFalse(fs.existsSync(tmpFileInRun), '临时参数文件应被清理');
  });

  it('success=false 时抛出明确错误并清理临时文件', async function () {
    let tmpPath = null;
    let caught = null;
    try {
      await fetchWorkOrderList({
        startTime: '2026-12-01 00:00:00',
        username: 'u1',
        password: 'p1',
        execFileSyncFn: (cmd, args) => {
          tmpPath = args[args.length - 1];
          return 'RESULT:' + JSON.stringify({ success: false, error: 'A8 登录失败' });
        },
      });
    } catch (e) {
      caught = e;
    }
    assert.instanceOf(caught, Error);
    assert.include(caught.message, 'A8 登录失败');
    assert.isFalse(fs.existsSync(tmpPath));
  });

  it('子进程异常时附带 stderr 信息并抛出', async function () {
    let caught = null;
    try {
      await fetchWorkOrderList({
        startTime: '2026-12-01 00:00:00',
        username: 'u1',
        password: 'p1',
        execFileSyncFn: () => {
          const err = new Error('exit code 1');
          err.stderr = 'Traceback: ModuleNotFoundError: requests';
          throw err;
        },
      });
    } catch (e) {
      caught = e;
    }
    assert.instanceOf(caught, Error);
    assert.include(caught.message, 'ModuleNotFoundError');
  });
});
