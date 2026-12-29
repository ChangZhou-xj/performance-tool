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

describe('周报新版模板未完成事项（week）', function () {
  it('待办需求显示进行中、待办缺陷显示待解决，已办显示已完成', function () {
    var md = buildWeekReportMarkdown({
      startDate: new Date(2026, 11, 28),
      endDate: new Date(2027, 0, 3),
      pendingDemands: [{ key: 'D1', ticketNo: 'KFXQ-A', title: '未完成需求A', proposeTime: '2026-12-28 09:00' }],
      completedDemands: [{ key: 'D2', ticketNo: 'KFXQ-C', title: '已完成需求C', proposeTime: '2026-12-20 09:00' }],
      pendingDefects: [{ key: 'B1', ticketNo: 'QXWT-A', title: '待解决缺陷A', proposeTime: '2026-12-28 10:00' }],
      completedDefects: [],
    }, null);
    var demandPart = md.slice(md.indexOf('1.需求'), md.indexOf('2.缺陷'));
    var defectPart = md.slice(md.indexOf('2.缺陷'));
    assert.include(demandPart, '| KFXQ-A | 未完成需求A | 进行中 |');
    assert.include(demandPart, '| KFXQ-C | 已完成需求C | 已完成 |');
    assert.include(defectPart, '| QXWT-A | 待解决缺陷A | 待解决 |');
  });

  it('无待办事项时统计为 0 且对应小节显示暂无', function () {
    var md = buildWeekReportMarkdown({
      startDate: new Date(2026, 11, 28),
      endDate: new Date(2027, 0, 3),
      pendingDemands: [], completedDemands: [], pendingDefects: [], completedDefects: [],
    }, null);
    assert.include(md, '1.需求\n暂无');
    assert.include(md, '2.缺陷\n暂无');
  });
});
