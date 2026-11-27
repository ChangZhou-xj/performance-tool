'use strict';
var assert = require('chai').assert;
var DownloadWorkRecord = require('../download-work-record');

function progressError(code, msg) {
  return new Error(
    'MCP API Error (-32603): tool execution failed (tool: manage.export_progress): ' +
      'type:business, code:' + code + ', msg:' + msg,
  );
}

describe('DownloadWorkRecord.getDownloadUrl() 导出任务失败恢复', function () {
  this.timeout(30000);

  var originals = {};
  var originalInfo;
  var originalWarn;

  beforeEach(function () {
    originals.callMcpApi = DownloadWorkRecord.callMcpApi;
    originals.createExportTask = DownloadWorkRecord.createExportTask;
    originalInfo = console.info;
    originalWarn = console.warn;
    console.info = function () {};
    console.warn = function () {};
  });

  afterEach(function () {
    DownloadWorkRecord.callMcpApi = originals.callMcpApi;
    DownloadWorkRecord.createExportTask = originals.createExportTask;
    console.info = originalInfo;
    console.warn = originalWarn;
  });

  it('任务内容读取失败时重新创建导出任务并下载成功', async function () {
    var created = 0;
    DownloadWorkRecord.createExportTask = async function () {
      created += 1;
      return 'task-' + (created + 1);
    };
    DownloadWorkRecord.callMcpApi = async function (tool, args) {
      assert.equal(tool, 'manage.export_progress');
      if (args.task_id === 'task-1') {
        throw progressError(323908, '导出时文档内容读取失败，请关闭并重新打开文档后再导出[10328]');
      }
      return { progress: 100, file_url: 'https://example.com/work-record.xlsx' };
    };

    var url = await DownloadWorkRecord.getDownloadUrl('task-1');

    assert.equal(url, 'https://example.com/work-record.xlsx');
    assert.equal(created, 1, '应重新创建一次导出任务');
  });

  it('任务持续失败达到上限后抛出任务失败错误', async function () {
    var created = 0;
    DownloadWorkRecord.createExportTask = async function () {
      created += 1;
      return 'task-' + (created + 1);
    };
    DownloadWorkRecord.callMcpApi = async function () {
      throw progressError(323908, '导出时文档内容读取失败');
    };

    var caught = null;
    try {
      await DownloadWorkRecord.getDownloadUrl('task-1');
    } catch (error) {
      caught = error;
    }

    assert.instanceOf(caught, Error);
    assert.match(caught.message, /323908/);
    assert.equal(created, 2, '最多重新创建 2 次，共尝试 3 个导出任务');
  });
});
