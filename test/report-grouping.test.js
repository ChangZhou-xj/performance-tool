'use strict';

var assert = require('chai').assert;
var {
  groupNextPlanItems,
  buildReportMarkdown,
  buildWeekReportMarkdown,
} = require('../generate-report-kf');

function makeItem(projectName) {
  return { key: projectName, text: projectName, projectName: projectName };
}

describe('groupNextPlanItems()', function () {

  it('项目对接与开发工作正确分组', function () {
    var items = [
      makeItem('辽宁省沈阳大学智慧财务一体化实施服务项目'),
      makeItem('内部开发'),
      makeItem('个旧市智能支出服务与监督管理平台实施项目'),
      makeItem('自主优化'),
    ];
    var result = groupNextPlanItems(items);
    assert.lengthOf(result.dockingItems, 2);
    assert.lengthOf(result.devItems, 2);
  });

  it('projectName 为空归入开发工作', function () {
    var result = groupNextPlanItems([makeItem(''), makeItem(undefined), makeItem(null)]);
    assert.lengthOf(result.dockingItems, 0);
    assert.lengthOf(result.devItems, 3);
  });

  it('空列表返回两组都为空', function () {
    var result = groupNextPlanItems([]);
    assert.lengthOf(result.dockingItems, 0);
    assert.lengthOf(result.devItems, 0);
  });
});

describe('日报需求与缺陷分组顺序', function () {
  it('需求先待完成后已完成，缺陷先待解决后已完成', function () {
    var md = buildReportMarkdown('day', {
      startDate: new Date(2026, 11, 28),
      pendingDemands: [{ key: 'pd1', ticketNo: 'KFXQ-P1', projectName: 'P', title: '待需求' }],
      completedDemands: [{ key: 'cd1', ticketNo: 'KFXQ-C1', projectName: 'P', title: '完需求' }],
      pendingDefects: [{ key: 'pp1', ticketNo: 'QXWT-P1', projectName: 'P', title: '待缺陷' }],
      completedDefects: [{ key: 'cp1', ticketNo: 'QXWT-C1', projectName: 'P', title: '完缺陷' }],
    }, null);

    var demandPart = md.slice(md.indexOf('1、需求'), md.indexOf('2、缺陷'));
    var defectPart = md.slice(md.indexOf('2、缺陷'));
    assert.isBelow(demandPart.indexOf('待完成(1)'), demandPart.indexOf('已完成(1)'));
    assert.isBelow(defectPart.indexOf('待解决(1)'), defectPart.indexOf('已完成(1)'));
  });
});

describe('buildWeekReportMarkdown 未完成工作（week）', function () {
  it('列出全部未完成工作', function () {
    var md = buildWeekReportMarkdown({
      month: 6,
      monthlyDemandProgress: { month: 6, completedCount: 0, inProgressCount: 1 },
      demands: [], defectToDemands: [], ppDefects: [], nonPpDefects: [],
      nextPlanItems: [{ key: 'A', text: '未完成事项A', plannedFinish: '2026-06-28' }],
    }, null);
    assert.include(md, '未完成事项A');
  });

  it('无未完成工作时显示暂无', function () {
    var md = buildWeekReportMarkdown({
      month: 6,
      monthlyDemandProgress: { month: 6, completedCount: 0, inProgressCount: 0 },
      demands: [], defectToDemands: [], ppDefects: [], nonPpDefects: [],
      nextPlanItems: [],
    }, null);
    assert.ok(/未完成工作\n\s+暂无/.test(md));
  });
});
