'use strict';

var assert = require('chai').assert;
var fs = require('fs');
var os = require('os');
var path = require('path');
var {
  parseEmailList,
  resolveWeekRecipients,
  parseYmd,
  parseCliArgs,
  getWeekDateLabel,
  sendWeeklyReportEmail,
} = require('../send-week-email');

describe('send-week-email 工具函数', function () {
  it('parseEmailList 去空格并按邮箱去重', function () {
    var list = parseEmailList(' a@x.com , 张三<a@x.com>, b@x.com ,,');
    assert.deepEqual(list, ['a@x.com', 'b@x.com']);
    assert.deepEqual(parseEmailList(''), []);
  });

  it('resolveWeekRecipients 优先 WEEK 配置并回退默认，剔除与收件人重复的抄送', function () {
    var r1 = resolveWeekRecipients({
      EMAIL_TO: 'lead@x.com',
      EMAIL_CC: 'lead@x.com, other@x.com',
    });
    assert.deepEqual(r1, { to: ['lead@x.com'], cc: ['other@x.com'] });

    var r2 = resolveWeekRecipients({
      EMAIL_TO: 'day@x.com',
      EMAIL_CC: 'daycc@x.com',
      EMAIL_WEEK_TO: 'w1@x.com,w2@x.com',
      EMAIL_WEEK_CC: 'w1@x.com,w3@x.com',
    });
    assert.deepEqual(r2, { to: ['w1@x.com', 'w2@x.com'], cc: ['w3@x.com'] });
  });

  it('parseYmd 校验日期合法性', function () {
    var d = parseYmd('2026-12-29');
    assert.equal(d.getFullYear(), 2026);
    assert.equal(d.getMonth(), 11);
    assert.equal(d.getDate(), 29);
    assert.throws(function () { parseYmd('2026-02-30'); }, /无效日期/);
    assert.throws(function () { parseYmd('2026/12/29'); }, /日期格式错误/);
  });

  it('parseCliArgs 解析位置日期与开关参数', function () {
    var o = parseCliArgs(['2026-12-28', '--dry-run', '--keep-file', '--subject=测试周报']);
    assert.equal(o.dryRun, true);
    assert.equal(o.keepFile, true);
    assert.equal(o.subject, '测试周报');
    assert.equal(o.targetDate.getDate(), 28);
    assert.throws(function () { parseCliArgs(['--unknown']); }, /未识别的参数/);
  });

  it('getWeekDateLabel 跨月周与 generate-report-kf 命名一致', function () {
    assert.equal(getWeekDateLabel(new Date(2026, 11, 29)), '20261228-03');
    assert.equal(getWeekDateLabel(new Date(2027, 0, 3)), '20261228-03');
    assert.equal(getWeekDateLabel(new Date(2026, 11, 28)), '20261228-03');
  });
});

describe('sendWeeklyReportEmail 流程（mock 依赖）', function () {
  var tmpDir;
  var reportFile;
  var sentMails;

  var baseEnv = {
    EMAIL_USER: 'me@x.com',
    EMAIL_PASSWORD: 'secret',
    EMAIL_TO: 'lead@x.com',
    EMAIL_CC: 'cc@x.com,lead@x.com',
    EMAIL_CHECK_WORKDAY: 'true',
    USER_NAME: '周兴杰',
    DEPARTMENT: '前端开发部门',
  };

  var quietLogger = { log: function () {}, warn: function () {}, error: function () {} };

  function makeDeps(overrides) {
    sentMails = [];
    return Object.assign({
      holidayService: {
        getDateInfo: async function () {
          return { date: '2026-12-29', type: '工作日', description: '正常', isWorkday: true };
        },
      },
      generateReportFn: async function () {
        fs.writeFileSync(reportFile, '# 周报测试\n| 类别 | 序号 |\n| --- | --- |\n| 待完成(0) | |\n', 'utf-8');
        return reportFile;
      },
      emailService: {
        generateHtmlFromMarkdown: function () {
          return '<html><table><tr><td>ok</td></tr></table></html>';
        },
        sendMail: async function (opts) {
          sentMails.push(opts);
          return { success: true, messageId: 'mock-id' };
        },
      },
      logger: quietLogger,
    }, overrides || {});
  }

  beforeEach(function () {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'week-email-test-'));
    reportFile = path.join(tmpDir, '工作周报--前端开发部门--周兴杰--20261228-03.md');
  });

  afterEach(function () {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('非工作日直接跳过（显式开启 EMAIL_WEEK_CHECK_WORKDAY=true），不生成报告也不发邮件', async function () {
    var genCalled = false;
    var res = await sendWeeklyReportEmail({ env: Object.assign({}, baseEnv, { EMAIL_WEEK_CHECK_WORKDAY: 'true' }) }, makeDeps({
      holidayService: {
        getDateInfo: async function () {
          return { date: '2027-01-01', type: '节假日', description: '元旦', isWorkday: false };
        },
      },
      generateReportFn: async function () { genCalled = true; return reportFile; },
    }));
    assert.isTrue(res.skipped);
    assert.isFalse(genCalled);
    assert.lengthOf(sentMails, 0);
  });

  it('周六定时场景：未开启 EMAIL_WEEK_CHECK_WORKDAY 时即使非工作日也正常发送（不受日报 EMAIL_CHECK_WORKDAY 影响）', async function () {
    var env = Object.assign({}, baseEnv, {
      EMAIL_CHECK_WORKDAY: 'true', // 日报的全局开关不应影响周报
      EMAIL_WEEK_CHECK_WORKDAY: 'false',
    });
    delete env.EMAIL_WEEK_CHECK_WORKDAY; // 模拟完全未设置周报开关
    var res = await sendWeeklyReportEmail(
      { env: env, targetDate: new Date(2027, 0, 2) }, // 2027-01-02 周六
      makeDeps({
        holidayService: {
          getDateInfo: async function () {
            return { date: '2027-01-02', type: '周末', description: '周六', isWorkday: false };
          },
        },
      }),
    );
    assert.isTrue(res.success);
    assert.lengthOf(sentMails, 1);
  });

  it('正常发送：主题默认 Re：+文件名，抄送去重，默认删除报告文件', async function () {
    var res = await sendWeeklyReportEmail(
      { targetDate: new Date(2026, 11, 29), env: baseEnv },
      makeDeps(),
    );
    assert.isTrue(res.success);
    assert.lengthOf(sentMails, 1);
    assert.equal(sentMails[0].subject, 'Re：工作周报--前端开发部门--周兴杰--20261228-03');
    assert.deepEqual(sentMails[0].to, ['lead@x.com']);
    assert.deepEqual(sentMails[0].cc, ['cc@x.com']);
    assert.include(sentMails[0].html, '<table>');
    assert.isFalse(fs.existsSync(reportFile), '发送成功后默认删除报告文件');
  });

  it('dry-run 不发送邮件也不删除文件', async function () {
    var res = await sendWeeklyReportEmail(
      { targetDate: new Date(2026, 11, 29), dryRun: true, env: baseEnv },
      makeDeps(),
    );
    assert.isTrue(res.dryRun);
    assert.lengthOf(sentMails, 0);
    assert.isTrue(fs.existsSync(reportFile));
    assert.isTrue(fs.existsSync(res.previewPath));
    fs.unlinkSync(res.previewPath);
  });

  it('--no-generate 复用已生成文件且 --keep-file 保留文件', async function () {
    fs.mkdirSync(path.join(tmpDir, 'data'), { recursive: true });
    var cwd = process.cwd();
    try {
      process.chdir(tmpDir);
      var dataFile = path.join(tmpDir, 'data', '工作周报--前端开发部门--周兴杰--20261228-03.md');
      fs.writeFileSync(dataFile, '# 已有周报', 'utf-8');
      var res = await sendWeeklyReportEmail(
        { targetDate: new Date(2026, 11, 29), noGenerate: true, keepFile: true, env: baseEnv },
        makeDeps(),
      );
      assert.equal(res.reportFilePath, dataFile);
      assert.isTrue(fs.existsSync(dataFile));
    } finally {
      process.chdir(cwd);
    }
  });
});
