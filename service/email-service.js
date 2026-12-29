'use strict';
const nodemailer = require('nodemailer');
const Imap = require('imap');
const { simpleParser } = require('mailparser');
const fs = require('fs');
const path = require('path');

/**
 * 腾讯企业邮箱邮件服务
 */
class EmailService {
  constructor(config) {
    this.config = config;
    this.transporter = null;
    this.imapClient = null;
  }

  /**
   * 初始化邮件传输器
   */
  initTransporter() {
    if (!this.transporter) {
      this.transporter = nodemailer.createTransport({
        host: this.config.host,
        port: this.config.port,
        secure: this.config.secure, // true for 465, false for other ports
        auth: {
          user: this.config.user,
          pass: this.config.password,
        },
      });
    }
    return this.transporter;
  }

  /**
   * 初始化IMAP客户端（用于保存已发送邮件）
   */
  initImapClient() {
    if (!this.imapClient) {
      this.imapClient = new Imap({
        user: this.config.user,
        password: this.config.password,
        host: this.config.imapHost || 'imap.exmail.qq.com',
        port: this.config.imapPort || 993,
        tls: true,
        tlsOptions: { rejectUnauthorized: false }
      });
    }
    return this.imapClient;
  }

  /**
   * 将邮件保存到已发送文件夹
   * @param {Object} mailOptions - 邮件选项
   * @returns {Promise}
   */
  async saveToSentFolder(mailOptions) {
    return new Promise((resolve, reject) => {
      try {
        const imap = this.initImapClient();

        // 构造完整的邮件内容（RFC 822格式）
        const emailContent = this.buildRFC822Message(mailOptions);

        imap.once('ready', () => {
          // 打开已发送文件夹（不同邮箱可能名称不同）
          // 腾讯企业邮箱通常是 "Sent Messages" 或 "已发送"
          const sentFolder = this.config.sentFolder || 'Sent Messages';

          imap.openBox(sentFolder, false, (err, box) => {
            if (err) {
              console.warn('无法打开已发送文件夹:', err.message);
              imap.end();
              resolve(); // 不影响主流程
              return;
            }

            // 追加邮件到已发送文件夹
            imap.append(emailContent, { mailbox: sentFolder, flags: ['\\Seen'] }, (err) => {
              imap.end();
              if (err) {
                console.warn('保存到已发送文件夹失败:', err.message);
                resolve(); // 不影响主流程
              } else {
                console.log('✓ 已保存到已发送文件夹');
                resolve();
              }
            });
          });
        });

        imap.once('error', (err) => {
          console.warn('IMAP连接错误:', err.message);
          resolve(); // 不影响主流程
        });

        imap.connect();
      } catch (error) {
        console.warn('保存到已发送文件夹时出错:', error.message);
        resolve(); // 不影响主流程
      }
    });
  }

  /**
   * 构造RFC 822格式的邮件内容
   * @param {Object} mailOptions
   * @returns {Buffer}
   */
  buildRFC822Message(mailOptions) {
    const boundary = '----=_Part_' + Date.now();
    const date = new Date().toUTCString();

    let message = '';
    message += `From: ${mailOptions.from}\r\n`;
    message += `To: ${Array.isArray(mailOptions.to) ? mailOptions.to.join(', ') : mailOptions.to}\r\n`;
    if (mailOptions.cc) {
      message += `Cc: ${Array.isArray(mailOptions.cc) ? mailOptions.cc.join(', ') : mailOptions.cc}\r\n`;
    }
    message += `Subject: ${mailOptions.subject}\r\n`;
    message += `Date: ${date}\r\n`;
    message += `MIME-Version: 1.0\r\n`;
    message += `Content-Type: multipart/alternative; boundary="${boundary}"\r\n`;
    message += `\r\n`;

    // HTML部分
    message += `--${boundary}\r\n`;
    message += `Content-Type: text/html; charset=UTF-8\r\n`;
    message += `Content-Transfer-Encoding: quoted-printable\r\n`;
    message += `\r\n`;
    message += `${mailOptions.html}\r\n`;
    message += `\r\n`;
    message += `--${boundary}--\r\n`;

    return Buffer.from(message);
  }

  /**
   * 关闭 SMTP 连接池，释放资源
   * nodemailer 的 transporter 默认保持连接池活跃，会阻止 Node.js 进程退出
   */
  closeTransporter() {
    if (this.transporter) {
      this.transporter.close();
      this.transporter = null;
    }
  }

  /**
   * 发送邮件
   * @param {Object} mailOptions - 邮件选项
   * @param {string} mailOptions.from - 发件人
   * @param {string|Array} mailOptions.to - 收件人
   * @param {string|Array} mailOptions.cc - 抄送
   * @param {string} mailOptions.subject - 邮件主题
   * @param {string} mailOptions.html - 邮件HTML内容
   * @param {Array} mailOptions.attachments - 附件列表
   * @param {boolean} mailOptions.saveToSent - 是否保存到已发送（默认true）
   * @returns {Promise}
   */
  async sendMail(mailOptions) {
    try {
      const transporter = this.initTransporter();

      const options = {
        from: mailOptions.from || this.config.from,
        to: mailOptions.to,
        cc: mailOptions.cc,
        subject: mailOptions.subject,
        html: mailOptions.html,
        attachments: mailOptions.attachments || [],
      };

      // 发送邮件
      const info = await transporter.sendMail(options);
      console.log('✓ 邮件发送成功:', info.messageId);

      // 保存到已发送文件夹（如果启用）
      const saveToSent = mailOptions.saveToSent !== false; // 默认为true
      if (saveToSent && this.config.saveToSent !== false) {
        console.log('正在保存到已发送文件夹...');
        await this.saveToSentFolder(options);
      }

      // 关闭 SMTP 连接池，避免阻止 Node.js 事件循环退出
      this.closeTransporter();

      return {
        success: true,
        messageId: info.messageId,
      };
    } catch (error) {
      // 出错时也要关闭连接池
      this.closeTransporter();
      console.error('邮件发送失败:', error);
      throw error;
    }
  }

  /**
   * 根据Markdown文件生成HTML邮件内容
   * @param {string} markdownFilePath - Markdown文件路径
   * @returns {string} HTML内容
   */
  generateHtmlFromMarkdown(markdownFilePath) {
    if (!fs.existsSync(markdownFilePath)) {
      throw new Error(`文件不存在: ${markdownFilePath}`);
    }

    const content = fs.readFileSync(markdownFilePath, 'utf-8');

    // 转换内容为HTML
    let html = this.convertToHtml(content);

    // 包装在样式中
    return `
      <!DOCTYPE html>
      <html>
      <head>
        <meta charset="utf-8">
        <style>
          body {
            font-family: 'Microsoft YaHei', 'PingFang SC', Arial, sans-serif;
            line-height: 1.8;
            color: #333;
            margin: 0;
            padding: 20px;
            background-color: #f5f7fa;
          }
          .email-container {
            background-color: #ffffff;
            max-width: 1280px;
            margin: 0 auto;
            padding: 30px 40px;
            border-radius: 8px;
            box-shadow: 0 2px 8px rgba(0,0,0,0.06);
          }
          .work-table {
            width: 100%;
            border-collapse: collapse;
            margin: 8px 0 16px 0;
            font-size: 13px;
            line-height: 1.6;
            color: #1a1a1a;
          }
          .work-table th, .work-table td {
            border: 1px solid #999999;
            padding: 8px 6px;
            vertical-align: middle;
            word-break: break-word;
          }
          .work-table th {
            background-color: #f2f4f8;
            font-weight: 600;
            text-align: center;
          }
          .section-title {
            color: #1a1a1a;
            font-size: 15px;
            font-weight: 600;
            margin: 20px 0 10px 0;
            padding-left: 10px;
            border-left: 4px solid #409eff;
          }
          .sub-section-title {
            color: #303133;
            font-size: 14px;
            font-weight: 600;
            margin: 14px 0 8px 25px;
            padding-left: 8px;
            border-left: 3px solid #67c23a;
          }
          .meta-text {
            color: #606266;
            font-size: 13px;
            line-height: 1.6;
            margin: 4px 0 4px 25px;
          }
          .normal-text {
            color: #606266;
            font-size: 14px;
            line-height: 1.8;
            margin: 6px 0 6px 25px;
          }
          .work-item {
            margin: 10px 0 10px 25px;
            padding: 12px 15px;
            background-color: #f9fafb;
            border-left: 3px solid #e4e7ed;
            border-radius: 4px;
            font-size: 14px;
            line-height: 1.8;
          }
          .empty-text {
            color: #909399;
            font-size: 14px;
            font-style: italic;
            margin: 6px 0 6px 25px;
          }
          .footer {
            margin-top: 30px;
            padding-top: 15px;
            border-top: 1px solid #e4e7ed;
            color: #909399;
            font-size: 12px;
            text-align: center;
          }
        </style>
      </head>
      <body>
        <div class="email-container">
          ${html}
        </div>
      </body>
      </html>
    `;
  }

  /**
   * 将 Markdown 链接转换为 HTML <a> 标签，其余内容做 HTML 转义
   * @param {string} text - 包含可能 Markdown 链接的文本
   * @returns {string} 处理后的 HTML
   */
  renderInlineMarkdown(text) {
    // 匹配 [label](url) 格式
    const linkPattern = /\[([^\]]+)\]\(([^)]+)\)/g;
    let result = '';
    let lastIndex = 0;
    let match;
    while ((match = linkPattern.exec(text)) !== null) {
      // 先转义链接前的普通文本
      result += this.escapeHtml(text.slice(lastIndex, match.index));
      // 链接部分：label 转义，url 不转义（已是合法 URL）
      result += `<a href="${match[2]}" target="_blank">${this.escapeHtml(match[1])}</a>`;
      lastIndex = match.index + match[0].length;
    }
    // 转义剩余文本
    result += this.escapeHtml(text.slice(lastIndex));
    // 支持 **加粗** 语法（在 HTML 转义后替换，避免注入风险）
    result = result.replace(/\*\*([^*]+)\*\*/g, '<strong style="font-weight:bold;color:#1a1a1a;">$1</strong>');
    return result;
  }

  /**
   * 解析一行 Markdown 表格单元格
   */
  parseTableRow(line) {
    let s = String(line || '').trim();
    if (s.startsWith('|')) s = s.slice(1);
    if (s.endsWith('|')) s = s.slice(0, -1);
    // 按未转义的 | 切分
    const cells = s.split(/(?<!\\)\|/);
    return cells.map((c) => c.replace(/\\\|/g, '|').trim());
  }

  isTableSeparator(line) {
    if (!line || !line.includes('-')) return false;
    const cells = this.parseTableRow(line);
    return cells.length > 0 && cells.every((c) => /^:?-{3,}:?$/.test(c));
  }

  /**
   * 将 Markdown 表格行数组渲染为 HTML 表格。
   * 第一列形如 待完成(n)/已完成(n)/待解决(n) 的分组标签，若后续行第一列为空，则自动用 rowspan 纵向合并。
   */
  renderTable(tableLines) {
    const headers = this.parseTableRow(tableLines[0]);
    const bodyRows = tableLines.slice(2).map((l) => this.parseTableRow(l));

    const rowMeta = bodyRows.map(() => ({ span: 1, skip: false }));
    let groupStart = -1;
    let merging = false;
    bodyRows.forEach((row, r) => {
      const label = (row[0] || '').trim();
      if (r === 0 || label !== '') {
        groupStart = r;
        merging = /^(待完成|已完成|待解决)\(\d+\)$/.test(label);
      } else if (merging && groupStart >= 0) {
        rowMeta[r].skip = true;
        rowMeta[groupStart].span += 1;
      }
    });

    const isWeekTable = (headers[0] || '').trim() === '序号';
    const isCenterCol = (idx) => isWeekTable ? [0, 1, 4, 6].includes(idx) : idx <= 1;
    const isNowrapCol = (idx) => isWeekTable ? [0, 1, 4, 6].includes(idx) : idx <= 1;
    const isNowrapHead = (idx) => isWeekTable ? ![2, 3].includes(idx) : idx <= 1;

    let html = '<table class="work-table" border="1" cellspacing="0" cellpadding="6" style="width:100%;border-collapse:collapse;font-size:13px;line-height:1.6;margin:8px 0 16px 0;">';
    html += '<thead><tr>';
    for (let hIdx = 0; hIdx < headers.length; hIdx++) {
      const nowrap = isNowrapHead(hIdx) ? 'white-space:nowrap;' : '';
      html += `<th style="border:1px solid #999999;background-color:#f2f4f8;padding:8px 6px;text-align:center;font-weight:600;${nowrap}">${this.renderInlineMarkdown(headers[hIdx])}</th>`;
    }
    html += '</tr></thead><tbody>';

    bodyRows.forEach((row, r) => {
      html += '<tr>';
      for (let c = 0; c < headers.length; c++) {
        if (c === 0 && rowMeta[r].skip) continue;
        const val = row[c] !== undefined ? row[c] : '';
        const rowspanAttr = c === 0 && rowMeta[r].span > 1 ? ` rowspan="${rowMeta[r].span}"` : '';
        const align = isCenterCol(c) ? 'center' : 'left';
        const nowrap = isNowrapCol(c) ? 'white-space:nowrap;' : '';
        html += `<td${rowspanAttr} style="border:1px solid #999999;padding:8px 6px;vertical-align:middle;text-align:${align};${nowrap}">${this.renderInlineMarkdown(val)}</td>`;
      }
      html += '</tr>';
    });

    html += '</tbody></table>';
    return html;
  }

  /**
   * 将文本内容转换为HTML
   * @param {string} content - 文本内容
   * @returns {string} HTML内容
   */
  convertToHtml(content) {
    const lines = content.split('\n');
    let html = '';
    let currentSection = '';

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      const trimmedLine = line.trim();
      const indent = line.length - line.trimStart().length;

      // 跳过空行
      if (!trimmedLine) {
        continue;
      }

      // 处理 Markdown 表格（含紧随其后的分隔行 | --- | --- |）
      if (trimmedLine.startsWith('|') && i + 1 < lines.length && this.isTableSeparator(lines[i + 1])) {
        const tableLines = [lines[i], lines[i + 1]];
        i += 2;
        while (i < lines.length && lines[i].trim().startsWith('|')) {
          tableLines.push(lines[i]);
          i++;
        }
        i--; // 循环末尾会再 i++
        html += this.renderTable(tableLines);
        continue;
      }

      // 处理章节标题（一、二、三等）
      if (/^[一二三四五六七八九十]、/.test(trimmedLine)) {
        currentSection = trimmedLine;
        html += `<div class="section-title">${this.renderInlineMarkdown(trimmedLine)}</div>`;
        continue;
      }

      // 处理新版日报/周报子标题（1、需求 / 2、缺陷 / 1.需求 / 2.缺陷）与缺陷统计行
      if (/^\d+[、.]\s*(需求|缺陷)$/.test(trimmedLine)) {
        html += `<div style="font-weight:bold;font-size:14px;margin:14px 0 6px 16px;color:#1a1a1a;">${this.renderInlineMarkdown(trimmedLine)}</div>`;
        continue;
      }
      if (/^缺陷日报\(/.test(trimmedLine)) {
        html += `<div style="font-weight:600;font-size:13px;margin:8px 0 6px 24px;color:#1a1a1a;">${this.renderInlineMarkdown(trimmedLine)}</div>`;
        continue;
      }

      // 处理子章节标题（今日新增单据、今日处理单据、剩余未解决单据）
      if (/^(今日新增单据|今日处理单据|剩余未解决单据（共计）)/.test(trimmedLine)) {
        html += `<div class="sub-section-title">${this.renderInlineMarkdown(trimmedLine)}</div>`;
        continue;
      }

      // 处理无活动摘要
      if (/^今日无新增\/处理/.test(trimmedLine)) {
        html += `<div class="empty-text">${this.renderInlineMarkdown(trimmedLine)}</div>`;
        continue;
      }

      // 处理数字编号的工作项（1、2、3、等）
      if (/^\d+[、\.]/.test(trimmedLine)) {
        html += `<div class="work-item">${this.renderInlineMarkdown(trimmedLine)}</div>`;
        continue;
      }

      // 处理"暂无"
      if (trimmedLine === '暂无' || trimmedLine === '暂无。') {
        html += `<div class="empty-text">${this.escapeHtml(trimmedLine)}</div>`;
        continue;
      }

      // 处理元数据行（缩进2格，如：问题单在线文档、后端分支、前端分支）
      if (indent === 2) {
        html += `<div class="meta-text">${this.renderInlineMarkdown(trimmedLine)}</div>`;
        continue;
      }

      // 处理其他普通文本（包括缩进的文本）
      html += `<div class="normal-text">${this.renderInlineMarkdown(trimmedLine)}</div>`;
    }

    return html;
  }

  /**
   * HTML转义
   * @param {string} text - 文本
   * @returns {string} 转义后的文本
   */
  escapeHtml(text) {
    const map = {
      '&': '&amp;',
      '<': '&lt;',
      '>': '&gt;',
      '"': '&quot;',
      "'": '&#039;'
    };
    return text.replace(/[&<>"']/g, m => map[m]);
  }

  /**
   * 发送日报邮件
   * @param {Object} options
   * @param {string} options.reportFilePath - 日报文件路径
   * @param {string|Array} options.to - 收件人
   * @param {string|Array} options.cc - 抄送
   * @param {string} options.subject - 邮件主题
   * @param {Array} options.attachments - 附件列表
   * @param {boolean} options.saveToSent - 是否保存到已发送（默认true）
   * @returns {Promise}
   */
  async sendDailyReport(options) {
    const html = this.generateHtmlFromMarkdown(options.reportFilePath);

    return await this.sendMail({
      to: options.to,
      cc: options.cc,
      subject: options.subject,
      html: html,
      attachments: options.attachments || [],
      saveToSent: options.saveToSent,
    });
  }
}

module.exports = EmailService;
