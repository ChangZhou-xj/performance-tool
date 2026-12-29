'use strict';

var assert = require('chai').assert;
var { extractDeveloperReportData } = require('../generate-report-kf');

describe('extractDeveloperReportData A8 类型与单号分类', function () {
  it('KFXQ / 开发需求归入需求，QXWT / 缺陷管理归入缺陷（不再使用 Excel 分类）', async function () {
    var data = await extractDeveloperReportData('day', new Date(2026, 11, 28), {
      workOrderData: {
        pending: [
          { affairId: '1', kind: 'demand', ticketNo: 'KFXQ-CX-2026122800010', title: '新需求', projectName: 'P1' },
          { affairId: '2', kind: 'defect', ticketNo: 'QXWT-CX-2026122800011', title: '新缺陷', projectName: 'P2' },
        ],
        done: [
          { affairId: '3', kind: 'demand', ticketNo: 'KFXQ-CX-2026122800012', title: '已完成需求', projectName: 'P1', dealTime: '2026-12-28 15:00' },
          { affairId: '4', kind: 'defect', ticketNo: 'QXWT-CX-2026122800013', title: '已完成缺陷', projectName: 'P2', dealTime: '2026-12-28 16:00' },
          { affairId: '5', kind: 'defect', ticketNo: 'BUG-2026122800014', title: '非QXWT缺陷', projectName: 'P3', dealTime: '2026-12-28 17:00' },
        ],
      },
    });

    assert.lengthOf(data.pendingDemands, 1);
    assert.lengthOf(data.pendingDefects, 1);
    assert.lengthOf(data.completedDemands, 1);
    assert.lengthOf(data.completedDefects, 2);
    assert.lengthOf(data.demands, 1);
    assert.lengthOf(data.ppDefects, 1);
    assert.lengthOf(data.nonPpDefects, 1);
  });
});
