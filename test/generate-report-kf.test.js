'use strict';

var assert = require('chai').assert;
var {
  filterCompleted,
  completedTaskStatuses,
  extractDeveloperReportData,
  buildA8ReportData,
  buildReportMarkdown,
  buildWeekReportMarkdown,
} = require('../generate-report-kf');

describe('completedTaskStatuses / filterCompleted', function () {
  it('开发完成和任务完成视为完成状态', function () {
    assert.isTrue(completedTaskStatuses.has('开发完成'));
    assert.isTrue(completedTaskStatuses.has('任务完成'));
    assert.isFalse(completedTaskStatuses.has('进行中'));
    var items = [
      { key: '1', taskStatus: '开发完成' },
      { key: '2', taskStatus: '进行中' },
      { key: '3', taskStatus: '任务完成' },
    ];
    assert.lengthOf(filterCompleted(items), 2);
  });
});

function rawItem(overrides) {
  return Object.assign({
    affairId: 'A-' + Math.random(),
    kind: 'defect',
    ticketNo: 'QXWT-CX-2026122800001',
    projectName: '测试项目',
    title: '缺陷标题',
    proposer: '张三',
    proposeTime: '2026-12-28 10:00',
    planFinishTime: '2026-12-31',
    demandLevel: '高',
    riskWarning: '',
    status: '开发人员开发中',
    remark: '',
    dealTime: '2026-12-28 16:00',
  }, overrides);
}

describe('buildA8ReportData()', function () {
  it('待办归入待完成/待解决，已办按 dealTime 过滤到当日', function () {
    var data = buildA8ReportData('day', new Date(2026, 11, 28), {
      pending: [
        rawItem({ ticketNo: 'QXWT-1', kind: 'defect' }),
        rawItem({ ticketNo: 'KFXQ-1', kind: 'demand' }),
      ],
      done: [
        rawItem({ ticketNo: 'QXWT-2', kind: 'defect', dealTime: '2026-12-28 11:30' }),
        rawItem({ ticketNo: 'QXWT-3', kind: 'defect', proposeTime: '2026-12-28 09:00', dealTime: '2026-12-27 18:00' }),
        rawItem({ ticketNo: 'KFXQ-2', kind: 'demand', dealTime: '2026-12-28 15:00' }),
      ],
    });

    assert.lengthOf(data.pendingDefects, 1);
    assert.lengthOf(data.pendingDemands, 1);
    assert.lengthOf(data.completedDefects, 1);
    assert.equal(data.completedDefects[0].ticketNo, 'QXWT-2');
    assert.lengthOf(data.completedDemands, 1);
    assert.lengthOf(data.demands, 1);
  });

  it('同单同时出现在待办和已办时只归入待办，且按单号去重', function () {
    var data = buildA8ReportData('day', new Date(2026, 11, 28), {
      pending: [
        rawItem({ ticketNo: 'QXWT-1' }),
        rawItem({ ticketNo: 'QXWT-1', affairId: 'A-dup' }),
      ],
      done: [
        rawItem({ ticketNo: 'QXWT-1', dealTime: '2026-12-28 10:00' }),
        rawItem({ ticketNo: 'QXWT-2', dealTime: '2026-12-28 11:00' }),
        rawItem({ ticketNo: 'QXWT-2', dealTime: '2026-12-28 12:00' }),
      ],
    });
    assert.lengthOf(data.pendingDefects, 1);
    assert.lengthOf(data.completedDefects, 1);
    assert.equal(data.completedDefects[0].ticketNo, 'QXWT-2');
  });

  it('extractDeveloperReportData 通过注入的 fetcher 拉取 A8 数据', async function () {
    var calledParams = null;
    var data = await extractDeveloperReportData('day', new Date(2026, 11, 28), {
      fetchWorkOrderList: async function (params) {
        calledParams = params;
        return {
          pending: [rawItem({ ticketNo: 'QXWT-P1', kind: 'defect' })],
          done: [rawItem({ ticketNo: 'QXWT-D1', kind: 'defect', dealTime: '2026-12-28 14:00' })],
        };
      },
    });
    assert.equal(calledParams.startTime, '2026-12-28 00:00:00');
    assert.equal(calledParams.endTime, '2026-12-28 23:59:59');
    assert.lengthOf(data.pendingDefects, 1);
    assert.lengthOf(data.completedDefects, 1);
  });
});

describe('buildReportMarkdown 日报新版模板', function () {
  function makeDayData(overrides) {
    return Object.assign({
      startDate: new Date(2026, 11, 28),
      endDate: new Date(2026, 11, 28, 23, 59, 59),
      pendingDemands: [],
      completedDemands: [],
      pendingDefects: [],
      completedDefects: [],
      otherItems: [],
    }, overrides);
  }

  it('包含图片模板的章节结构、表头和缺陷日报统计行', function () {
    var md = buildReportMarkdown('day', makeDayData({
      pendingDefects: [rawItem({ ticketNo: 'QXWT-1' })],
      completedDefects: [rawItem({ ticketNo: 'QXWT-2' })],
    }), null);

    assert.include(md, '一、今日开发工作内容：');
    assert.include(md, '1、需求');
    assert.include(md, '2、缺陷');
    assert.include(md, '缺陷日报(2026-12-28): 待解决 1 个，已完成 1 个。');
    assert.include(md, '二、其他');
    assert.include(md, '三、风险预警');
    assert.include(md, '四、月度绩效任务');

    assert.include(
      md,
      '| 类别 | 序号 | A8工单 | 项目 | 工单标题 | 解决人 | 提出人 | 提出时间 | 计划完成时间 | 需求等级 | 风险预警 | 状态 |',
    );
    assert.include(
      md,
      '| 类别 | 序号 | A8工单 | 项目 | 工单标题 | 解决人 | 提出人 | 提出时间 | 备注 |',
    );

    // 章节顺序检查
    var idx1 = md.indexOf('一、今日开发工作内容：');
    var idx2 = md.indexOf('二、其他');
    var idx3 = md.indexOf('三、风险预警');
    var idx4 = md.indexOf('四、月度绩效任务');
    assert.isBelow(idx1, idx2);
    assert.isBelow(idx2, idx3);
    assert.isBelow(idx3, idx4);
  });

  it('分组类别标签包含数量且后续行留空供 HTML 合并单元格', function () {
    var md = buildReportMarkdown('day', makeDayData({
      pendingDefects: [
        rawItem({ ticketNo: 'QXWT-1' }),
        rawItem({ ticketNo: 'QXWT-2' }),
      ],
    }), null);

    assert.include(md, '| 待解决(2) | 1 | QXWT-1 |');
    assert.include(md, '|  | 2 | QXWT-2 |');
    assert.include(md, '| 已完成(0) |');
    assert.include(md, '| 待完成(0) |');
  });

  it('空数据时也渲染待完成(0)/已完成(0)表格与暂无', function () {
    var md = buildReportMarkdown('day', makeDayData(), null);
    assert.include(md, '缺陷日报(2026-12-28): 待解决 0 个，已完成 0 个。');
    assert.include(md, '待完成(0)');
    assert.include(md, '已完成(0)');
    assert.include(md, '待解决(0)');
    assert.isAtLeast(md.indexOf('暂无'), 0);
  });

  it('风险预警不为空时在「三、风险预警」列出明细', function () {
    var md = buildReportMarkdown('day', makeDayData({
      pendingDefects: [rawItem({ ticketNo: 'QXWT-R1', riskWarning: '联调环境阻塞' })],
    }), null);
    var section = md.slice(md.indexOf('三、风险预警'), md.indexOf('四、月度绩效任务'));
    assert.include(section, '联调环境阻塞');
    assert.include(section, 'QXWT-R1');
  });
});

describe('buildWeekReportMarkdown 参考图 7 列周报模板', function () {
  it('包含称呼语、两行加粗统计概览、1.需求/2.缺陷小节和 7 列表格', function () {
    var data = buildA8ReportData('week', new Date(2026, 11, 29), {
      pending: [
        rawItem({ ticketNo: 'QXWT-P', kind: 'defect', title: '未完成缺陷', productName: '预算绩效一体化', proposeTime: '2026-12-28 09:00' }),
        rawItem({ ticketNo: 'KFXQ-P', kind: 'demand', title: '未完成需求', proposeTime: '2026-12-20 09:00' }),
      ],
      done: [
        rawItem({ ticketNo: 'KFXQ-1', kind: 'demand', title: '本周完成需求', dealTime: '2026-12-28 10:00', proposeTime: '2026-12-28 08:00', productName: '内测标准产品' }),
        rawItem({ ticketNo: 'QXWT-1', kind: 'defect', title: '本周修复缺陷', dealTime: '2026-12-29 10:00', proposeTime: '2026-12-25 09:00' }),
        rawItem({ ticketNo: 'QXWT-OLD', kind: 'defect', title: '上周完成缺陷', dealTime: '2026-12-25 10:00' }),
      ],
    });
    var md = buildWeekReportMarkdown(data, null);
    assert.equal(buildReportMarkdown('week', data, null), md);

    assert.match(md, /^尊敬的领导，(上午好|下午好|晚上好)：/);
    assert.include(md, '一、本周开发工作内容：');
    assert.include(md, '**截止12月29号，目前缺陷剩余待办1个，待解决0个；待办需求1个，待解决0个。**');
    assert.include(md, '**本周共处理需求 1 个、缺陷 1 个**');
    assert.include(md, '1.需求\n');
    assert.include(md, '2.缺陷\n');
    assert.include(md, '| 序号 | 事项类型 | 单号 | 核心内容 | 处理状态 | 备注 | 来源 |');

    var demandPart = md.slice(md.indexOf('1.需求'), md.indexOf('2.缺陷'));
    assert.include(demandPart, '| 1 | 需求 | KFXQ-P | 【测试项目】未完成需求 | 进行中 |');
    assert.include(demandPart, '往期遗留');
    assert.include(demandPart, '| 2 | 需求 | KFXQ-1 | 【内测标准产品】本周完成需求 | 已完成 |');
    assert.include(demandPart, '本周新增');
    assert.notInclude(demandPart, 'QXWT-');

    var defectPart = md.slice(md.indexOf('2.缺陷'));
    assert.include(defectPart, '| 1 | 缺陷 | QXWT-P | 【预算绩效一体化】未完成缺陷 | 待解决 |');
    assert.include(defectPart, 'QXWT-1');
    assert.notInclude(defectPart, 'QXWT-OLD');
  });

  it('周报空数据时两行统计为 0 且小节显示暂无', function () {
    var data = buildA8ReportData('week', new Date(2026, 11, 29), { pending: [], done: [] });
    var md = buildWeekReportMarkdown(data, null);
    assert.include(md, '目前缺陷剩余待办0个，待解决0个；待办需求0个，待解决0个。');
    assert.include(md, '本周共处理需求 0 个、缺陷 0 个');
    assert.include(md, '1.需求\n暂无');
    assert.include(md, '2.缺陷\n暂无');
  });
});
