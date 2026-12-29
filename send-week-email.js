'use strict';

require('dotenv').config();
const fs = require('fs');
const os = require('os');
const path = require('path');
const EmailService = require('./service/email-service');
const HolidayService = require('./service/holiday-service');
const { generateReport } = require('./generate-report-kf');
const { USER_NAME, DEPARTMENT } = require('./config');

/**
 * 解析逗号分隔的邮箱列表（支持 "姓名<邮箱>" 格式）
 * @param {string} value
 * @returns {string[]}
 */
function parseEmailList(value) {
  if (!value) return [];
  const seen = new Set();
  const result = [];
  for (const part of String(value).split(',')) {
    const item = part.trim();
    if (!item) continue;
    const key = extractEmailAddress(item).toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(item);
  }
  return result;
}

/**
 * 提取纯邮箱地址（用于收件人与抄送去重）
 * @param {string} entry
 * @returns {string}
 */
function extractEmailAddress(entry) {
  const m = String(entry || '').match(/<([^>]+)>/);
  return (m ? m[1] : entry || '').trim();
}

/**
 * 计算周报邮件收件人 / 抄送人
 * - 优先使用 EMAIL_WEEK_TO / EMAIL_WEEK_CC，未设置时回退 EMAIL_TO / EMAIL_CC
 * - 抄送中已出现在收件人里的地址会被剔除
 */
function resolveWeekRecipients(env = process.env) {
  const to = parseEmailList(env.EMAIL_WEEK_TO || env.EMAIL_TO);
  const ccRaw = env.EMAIL_WEEK_CC !== undefined && String(env.EMAIL_WEEK_CC).trim() !== ''
    ? env.EMAIL_WEEK_CC
    : env.EMAIL_CC;
  const toAddresses = new Set(to.map((item) => extractEmailAddress(item).toLowerCase()));
  const cc = parseEmailList(ccRaw).filter(
    (item) => !toAddresses.has(extractEmailAddress(item).toLowerCase()),
  );
  return { to, cc };
}

/**
 * 解析 YYYY-MM-DD 日期字符串，失败抛错
 */
function parseYmd(str) {
  const m = String(str || '').trim().match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
  if (!m) throw new Error(`日期格式错误：${str}，请使用 YYYY-MM-DD`);
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  const d = new Date(year, month - 1, day);
  if (d.getFullYear() !== year || d.getMonth() !== month - 1 || d.getDate() !== day) {
    throw new Error(`无效日期：${str}`);
  }
  return d;
}

/**
 * 解析命令行参数
 * 支持：
 *   node send-week-email.js [YYYY-MM-DD]
 *     [--file <报告md路径>] [--no-generate] [--dry-run] [--keep-file]
 *     [--ignore-workday] [--check-workday] [--subject <邮件主题>]
 */
function parseCliArgs(args = []) {
  const options = {};
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--dry-run') options.dryRun = true;
    else if (arg === '--keep-file') options.keepFile = true;
    else if (arg === '--ignore-workday') options.ignoreWorkday = true;
    else if (arg === '--check-workday') options.checkWorkday = true;
    else if (arg === '--no-generate') options.noGenerate = true;
    else if (arg === '--file') options.filePath = args[++i];
    else if (arg.startsWith('--file=')) options.filePath = arg.slice('--file='.length);
    else if (arg === '--subject') options.subject = args[++i];
    else if (arg.startsWith('--subject=')) options.subject = arg.slice('--subject='.length);
    else if (/^\d{4}-\d{1,2}-\d{1,2}$/.test(arg)) options.targetDate = parseYmd(arg);
    else throw new Error(`未识别的参数：${arg}`);
  }
  return options;
}

/**
 * 计算本周周起始与文件名日期段（与 generate-report-kf.js 命名规则一致：YYYYMMDD-DD）
 */
function getWeekDateLabel(targetDate) {
  const dayOfWeek = targetDate.getDay();
  const diff = dayOfWeek === 0 ? -6 : 1 - dayOfWeek;
  const startDate = new Date(targetDate.getFullYear(), targetDate.getMonth(), targetDate.getDate() + diff);
  const endDate = new Date(startDate.getFullYear(), startDate.getMonth(), startDate.getDate() + 6);
  const pad = (v) => String(v).padStart(2, '0');
  const startYmd = `${startDate.getFullYear()}${pad(startDate.getMonth() + 1)}${pad(startDate.getDate())}`;
  return `${startYmd}-${pad(endDate.getDate())}`;
}

/**
 * 查找已生成的本周周报文件（--no-generate 模式使用）
 */
function findWeekReportFile(targetDate, userName = USER_NAME) {
  const dataDir = path.join(process.cwd(), 'data');
  if (!fs.existsSync(dataDir)) return null;
  const label = getWeekDateLabel(targetDate);
  const exactSuffix = `--${label}.md`;
  const files = fs.readdirSync(dataDir)
    .filter((f) => f.includes('工作周报') && f.endsWith(exactSuffix)
      && (!userName || f.includes(`--${userName}--`)))
    .sort()
    .reverse();
  return files.length > 0 ? path.join(dataDir, files[0]) : null;
}

function buildEmailConfig(env = process.env) {
  return {
    host: env.EMAIL_HOST || 'smtp.exmail.qq.com',
    port: Number(env.EMAIL_PORT || 465),
    secure: true,
    user: env.EMAIL_USER,
    password: env.EMAIL_PASSWORD,
    from: env.EMAIL_FROM || env.EMAIL_USER,
    imapHost: env.EMAIL_IMAP_HOST || 'imap.exmail.qq.com',
    imapPort: Number(env.EMAIL_IMAP_PORT || 993),
    sentFolder: env.EMAIL_SENT_FOLDER || 'Sent Messages',
    saveToSent: env.EMAIL_SAVE_TO_SENT !== 'false',
  };
}

/**
 * 生成并发送周报邮件
 * @param {Object} [options]
 * @param {Date} [options.targetDate] 周内任意日期，默认取 WEEK_REPORT_DATE 或今天
 * @param {string} [options.filePath] 指定报告文件（默认实时从 A8 生成）
 * @param {boolean} [options.noGenerate] 复用 data/ 下已生成的本周周报文件
 * @param {boolean} [options.dryRun] 只生成报告和 HTML 预览，不发邮件、不删文件
 * @param {boolean} [options.keepFile] 发送成功后保留 md 报告文件（默认删除，与日报一致）
 * @param {boolean} [options.ignoreWorkday] 跳过工作日检查
 * @param {string} [options.subject] 自定义邮件主题
 * @param {Object} [options.env] 环境变量对象（测试注入用）
 * @param {Object} [deps] 测试依赖注入 { generateReportFn, holidayService, emailService, logger }
 */
async function sendWeeklyReportEmail(options = {}, deps = {}) {
  const env = options.env || process.env;
  const logger = deps.logger || console;
  const targetDate = options.targetDate
    || (env.WEEK_REPORT_DATE ? parseYmd(env.WEEK_REPORT_DATE) : new Date());

  logger.log('====================================');
  logger.log('开始发送周报邮件');
  logger.log('执行时间:', new Date().toLocaleString('zh-CN'));
  logger.log('====================================\n');

  // 工作日检查：周报默认定时在周六（0 16 * * 6），因此默认不做工作日拦截，周六照常发送。
  // 如需节假日/周末跳过，显式设置 EMAIL_WEEK_CHECK_WORKDAY=true（或加 --check-workday）开启；
  // 不受日报 EMAIL_CHECK_WORKDAY 配置影响。
  const checkWorkday = !options.ignoreWorkday && (
    options.checkWorkday === true || env.EMAIL_WEEK_CHECK_WORKDAY === 'true'
  );
  if (checkWorkday) {
    const holidayService = deps.holidayService || new HolidayService();
    logger.log('检查目标日期是否为工作日...');
    const dateInfo = await holidayService.getDateInfo(targetDate);
    logger.log(`日期: ${dateInfo.date}`);
    logger.log(`类型: ${dateInfo.type}`);
    logger.log(`说明: ${dateInfo.description}`);
    if (!dateInfo.isWorkday) {
      logger.log('\n⏸️  目标日期不是工作日，跳过发送周报邮件');
      logger.log('====================================\n');
      return { skipped: true, reason: '非工作日' };
    }
    logger.log('✓ 目标日期是工作日，继续执行\n');
  }

  const { to, cc } = resolveWeekRecipients(env);
  if (to.length === 0) {
    throw new Error('未配置收件人，请设置 EMAIL_WEEK_TO 或 EMAIL_TO 环境变量');
  }

  // 1. 准备周报 Markdown 文件
  let reportFilePath = options.filePath || null;
  if (!reportFilePath) {
    if (options.noGenerate) {
      reportFilePath = findWeekReportFile(targetDate);
      if (!reportFilePath) {
        throw new Error(`未找到已生成的本周周报文件（${getWeekDateLabel(targetDate)}），请去掉 --no-generate 重新生成`);
      }
    } else {
      const generateReportFn = deps.generateReportFn || generateReport;
      logger.log('正在从 A8 拉取数据生成最新周报...');
      reportFilePath = await generateReportFn('week', targetDate);
    }
  }
  if (!reportFilePath || !fs.existsSync(reportFilePath)) {
    throw new Error(`周报文件不存在：${reportFilePath}`);
  }

  const subject = options.subject
    || env.EMAIL_WEEK_SUBJECT
    || `Re：${path.basename(reportFilePath, '.md')}`;
  const department = env.DEPARTMENT || DEPARTMENT || '前端开发部门';
  const userName = env.USER_NAME || USER_NAME || '';
  logger.log(`使用周报文件: ${reportFilePath}`);
  logger.log(`部门/人员: ${department} / ${userName}`);

  // 2. 渲染邮件 HTML（支持表格与类别合并单元格）
  const emailConfig = buildEmailConfig(env);
  const emailService = deps.emailService || new EmailService(emailConfig);
  const html = emailService.generateHtmlFromMarkdown(reportFilePath);

  // dry-run：输出预览 HTML 到临时目录，不发邮件、不删除报告文件
  if (options.dryRun) {
    const previewPath = path.join(os.tmpdir(), `week-report-preview-${Date.now()}.html`);
    fs.writeFileSync(previewPath, html, 'utf-8');
    logger.log('\n[DRY-RUN] 仅预览，不发送邮件、不删除报告文件');
    logger.log('邮件主题:', subject);
    logger.log('收件人:', to.join(', '));
    if (cc.length) logger.log('抄送:', cc.join(', '));
    logger.log('HTML 预览文件:', previewPath);
    return { dryRun: true, subject, to, cc, html, previewPath, reportFilePath };
  }

  // 3. 实际发送校验
  if (!emailConfig.user || !emailConfig.password) {
    throw new Error('邮件配置不完整，请检查 EMAIL_USER 和 EMAIL_PASSWORD 环境变量');
  }

  logger.log('\n正在发送周报邮件...');
  await emailService.sendMail({
    to,
    cc: cc.length > 0 ? cc : undefined,
    subject,
    html,
  });

  // 发送成功后清理报告文件（与 send-email.js 行为一致，可通过 --keep-file 保留）
  if (!options.keepFile && fs.existsSync(reportFilePath)) {
    fs.unlinkSync(reportFilePath);
    logger.log(`🧹 已删除本周周报文件: ${reportFilePath}`);
  }

  logger.log('\n====================================');
  logger.log('✅ 周报邮件发送成功！');
  logger.log('====================================');
  logger.log('主题:', subject);
  logger.log('收件人:', to.join(', '));
  if (cc.length > 0) logger.log('抄送:', cc.join(', '));
  logger.log('====================================\n');

  return { success: true, subject, to, cc, reportFilePath };
}

if (require.main === module) {
  let options;
  try {
    options = parseCliArgs(process.argv.slice(2));
  } catch (err) {
    console.error(`❌ 参数错误: ${err.message}`);
    process.exit(1);
  }

  sendWeeklyReportEmail(options)
    .then(() => {
      // 显式退出，避免 SMTP/IMAP 残留 socket 导致进程不结束（与 send-email.js 一致）
      process.exit(0);
    })
    .catch((error) => {
      console.error('\n====================================');
      console.error('❌ 周报邮件发送失败');
      console.error('====================================');
      console.error('错误信息:', error.message);
      console.error('====================================\n');
      process.exit(1);
    });
}

module.exports = {
  parseEmailList,
  extractEmailAddress,
  resolveWeekRecipients,
  parseYmd,
  parseCliArgs,
  getWeekDateLabel,
  findWeekReportFile,
  sendWeeklyReportEmail,
};
