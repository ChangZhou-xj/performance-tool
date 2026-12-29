'use strict';

var assert = require('chai').assert;
var { buildReportMarkdown } = require('../generate-report-kf');

function makeReportData(overrides) {
  return Object.assign({
    startDate: new Date(2026, 6, 6),
    endDate: new Date(2026, 6, 6),
    pendingDemands: [],
    completedDemands: [],
    pendingDefects: [],
    completedDefects: [],
    otherItems: [],
  }, overrides);
}

function extractOtherSection(md) {
  var otherPos = md.indexOf('二、其他');
  var riskPos = md.indexOf('三、风险预警');
  assert.isAbove(otherPos, 0, '应存在「二、其他」板块');
  assert.isAbove(riskPos, otherPos, '「三、风险预警」应在「二、其他」之后');
  return md.slice(otherPos, riskPos);
}

describe('buildReportMarkdown 二、其他 板块（day）', function () {

  it('有其他事项时显示在「二、其他」中', function () {
    var data = makeReportData({
      otherItems: [
        { key: 'm1', text: '代码迁移：迁移代码 KFXQ-CX-001' },
        { key: 'p1', text: '项目打包：打包发布 TJ001' },
      ],
    });
    var section = extractOtherSection(buildReportMarkdown('day', data, null));
    assert.include(section, '代码迁移');
    assert.include(section, '项目打包');
    assert.notInclude(section, '暂无');
  });

  it('无其他事项时显示「暂无」', function () {
    var section = extractOtherSection(buildReportMarkdown('day', makeReportData(), null));
    assert.include(section, '暂无');
  });
});
