'use strict';

var assert = require('chai').assert;
var EmailService = require('../service/email-service');
var { buildReportMarkdown } = require('../generate-report-kf');

function makeService() {
  return new EmailService({ host: 'localhost', port: 465, user: 't@t', password: 'x' });
}

describe('EmailService Markdown 表格渲染', function () {
  it('标准 Markdown 表格转为带边框 HTML table 并转义内容', function () {
    var svc = makeService();
    var md = [
      '| 类别 | 名称 |',
      '| --- | --- |',
      '| 待完成(1) | <脚本> |',
    ].join('\n');
    var html = svc.convertToHtml(md);
    assert.include(html, '<table');
    assert.include(html, '<th');
    assert.include(html, '<td');
    assert.include(html, '&lt;脚本&gt;');
    assert.notInclude(html, '<脚本>');
    assert.include(html, '</table>');
  });

  it('第一列分组标签通过 rowspan 合并后续空白类别单元格', function () {
    var svc = makeService();
    var md = [
      '| 类别 | 序号 | A8工单 |',
      '| --- | --- | --- |',
      '| 待解决(3) | 1 | QX1 |',
      '|  | 2 | QX2 |',
      '|  | 3 | QX3 |',
      '| 已完成(1) | 1 | QX4 |',
    ].join('\n');
    var html = svc.convertToHtml(md);
    assert.include(html, 'rowspan="3"');
    // tbody 中共 4 行：<tr> 4 个 + thead 1 个
    var trCount = (html.match(/<tr>/g) || []).length;
    assert.equal(trCount, 5);
    // 合并后第 2 行只剩 2 个 td（序号和单号），不输出第一列空 td
    var rows = html.match(/<tr>[\s\S]*?<\/tr>/g);
    assert.equal((rows[2].match(/<td/g) || []).length, 2);
    assert.include(rows[2], 'QX2');
  });

  it('非分组列标签不做合并', function () {
    var svc = makeService();
    var md = [
      '| 名称 | 说明 |',
      '| --- | --- |',
      '| A | 第一行 |',
      '|  | 第二行 |',
    ].join('\n');
    var html = svc.convertToHtml(md);
    assert.notInclude(html, 'rowspan');
  });

  it('完整日报 Markdown 渲染出需求(12列)和缺陷(9列)两张表', function () {
    var svc = makeService();
    var md = buildReportMarkdown('day', {
      startDate: new Date(2026, 11, 28),
      pendingDemands: [],
      completedDemands: [],
      pendingDefects: [
        { key: '1', ticketNo: 'QX1', projectName: 'P', title: 'T1' },
        { key: '2', ticketNo: 'QX2', projectName: 'P', title: 'T2' },
      ],
      completedDefects: [{ key: '3', ticketNo: 'QX3', projectName: 'P', title: 'T3' }],
    }, null);
    var html = svc.convertToHtml(md);
    var tables = html.match(/<table[\s\S]*?<\/table>/g);
    assert.lengthOf(tables, 2);
    assert.equal((tables[0].match(/<th[ >]/g) || []).length, 12);
    assert.equal((tables[1].match(/<th[ >]/g) || []).length, 9);
    assert.include(tables[1], 'rowspan="2"');
    assert.include(html, '缺陷日报(2026-12-28): 待解决 2 个，已完成 1 个。');
  });
});
