'use strict';

const fs = require('fs');
const path = require('path');
const xlsx = require('xlsx');
const { getWorkRecordPath } = require('./service/index');
const { USER_NAME, DEPARTMENT } = require('./config');
const { isEmpty } = require('./service');
const { fetchWorkOrderList, formatHandlerInfo } = require('./service/a8-service');
const { matchProject } = require('./service/project-match');

const REPORT_TYPE_MAP = {
	day: '日报',
	week: '周报',
	month: '月报',
};

const allowedTaskStatuses = new Set([
	'开发完成',
	'测试中',
	'测试完成',
	'任务完成',
]);

const completedTaskStatuses = new Set(['开发完成', '任务完成']);
const inProgressTaskStatuses = new Set(['进行中']);

function getDateRange(type, targetDate) {
	const date = targetDate || new Date();
	let startDate;
	let endDate;

	if (type === 'day') {
		startDate = new Date(date.getFullYear(), date.getMonth(), date.getDate());
		endDate = new Date(
			date.getFullYear(),
			date.getMonth(),
			date.getDate(),
			23,
			59,
			59,
			999,
		);
	} else if (type === 'week') {
		const dayOfWeek = date.getDay();
		const diff = dayOfWeek === 0 ? -6 : 1 - dayOfWeek;
		startDate = new Date(date.getFullYear(), date.getMonth(), date.getDate() + diff);
		endDate = new Date(
			startDate.getFullYear(),
			startDate.getMonth(),
			startDate.getDate() + 6,
			23,
			59,
			59,
			999,
		);
	} else if (type === 'month') {
		startDate = new Date(date.getFullYear(), date.getMonth(), 1);
		endDate = new Date(
			date.getFullYear(),
			date.getMonth() + 1,
			0,
			23,
			59,
			59,
			999,
		);
	} else {
		throw new Error('类型错误，仅支持 day、week 或 month');
	}

	return { startDate, endDate };
}

function parseDate(dateStr) {
	const str = String(dateStr || '').trim();
	if (!str) return null;

	let year;
	let month;
	let day;
	if (/^\d{4}-\d{1,2}-\d{1,2}/.test(str)) {
		const parts = str.slice(0, 10).split('-');
		year = parseInt(parts[0], 10);
		month = parseInt(parts[1], 10) - 1;
		day = parseInt(parts[2], 10);
	} else {
		const parts = str.split(/[年月日]/).filter(Boolean);
		if (parts.length !== 3) return null;
		year = parseInt(parts[0], 10);
		month = parseInt(parts[1], 10) - 1;
		day = parseInt(parts[2], 10);
	}

	const date = new Date(year, month, day);
	if (
		isNaN(date.getTime()) ||
		date.getFullYear() !== year ||
		date.getMonth() !== month ||
		date.getDate() !== day
	)
		return null;

	return date;
}

function parseDateTime(dateTimeStr) {
	const str = String(dateTimeStr || '').trim();
	const m = str.match(/^(\d{4})-(\d{1,2})-(\d{1,2})(?:[ T](\d{1,2}):(\d{1,2})(?::(\d{1,2}))?)?/);
	if (!m) return null;
	const date = new Date(
		Number(m[1]),
		Number(m[2]) - 1,
		Number(m[3]),
		Number(m[4] || 0),
		Number(m[5] || 0),
		Number(m[6] || 0),
		0,
	);
	return isNaN(date.getTime()) ? null : date;
}

function formatISODate(date) {
	const pad = (v) => String(v).padStart(2, '0');
	return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

function formatDateTimeParam(date, endOfDay = false) {
	return `${formatISODate(date)} ${endOfDay ? '23:59:59' : '00:00:00'}`;
}

function isDateInRange(dateStr, startDate, endDate) {
	const date = parseDate(dateStr);
	if (!date) return false;
	return date >= startDate && date <= endDate;
}

function formatDateCN(date) {
	return `${date.getFullYear()}年${date.getMonth() + 1}月${date.getDate()}日`;
}

function getChineseMonth(month) {
	const months = [
		'',
		'一',
		'二',
		'三',
		'四',
		'五',
		'六',
		'七',
		'八',
		'九',
		'十',
		'十一',
		'十二',
	];
	return months[month] || String(month);
}

function getText(row, index) {
	if (index === -1 || typeof index === 'undefined') return '';
	return String(row[index] || '').trim();
}

function getColumnIndexMap(headers) {
	return {
		registrant: headers.findIndex((h) => h === '登记人'),
		registerDate: headers.findIndex((h) => h === '登记日期'),
		regDate: headers.findIndex((h) => h === '开发完成日期'),
		category: headers.findIndex((h) => h === '类别'),
		taskContent: headers.findIndex((h) => h === '任务内容'),
		projectName: headers.findIndex((h) => h === '项目名称'),
		productType: headers.findIndex((h) => h === '产品类型'),
		productId: headers.findIndex((h) => h === '产品标识'),
		ticketNo: headers.findIndex((h) => h === 'A8单号、任务/问题列表编号'),
		commitNo: headers.findIndex((h) => h === '提交编号'),
		commitInfo: headers.findIndex((h) => h === '提交信息'),
		taskStatus: headers.findIndex((h) => h === '任务状态'),
		demandLevel: headers.findIndex((h) => h === '需求等级'),
		plannedFinish: headers.findIndex((h) => h === '计划完成日期'),
		defectDetector: headers.findIndex((h) => h === '缺陷引出人员'),
		defectTime: headers.findIndex((h) => h === '缺陷引出日期'),
		defectDepartment: headers.findIndex((h) => h === '缺陷引出部门'),
		firstReviewer: headers.findIndex((h) => h === '初审人'),
		firstReviewDate: headers.findIndex((h) => h === '初审日期'),
		finalReviewer: headers.findIndex((h) => h === '终审人'),
		finalReviewDate: headers.findIndex((h) => h === '终审日期'),
		verifier: headers.findIndex((h) => h === '复核人'),
		verifyDate: headers.findIndex((h) => h === '复核日期'),
	};
}

function buildRecord(row, colIndex) {
	const registerDate = getText(row, colIndex.registerDate);
	const category = getText(row, colIndex.category);
	const taskContent = getText(row, colIndex.taskContent);
	const productType = getText(row, colIndex.productType);
	const projectName = getText(row, colIndex.projectName);
	const productId = getText(row, colIndex.productId);
	const regDate = getText(row, colIndex.regDate);
	const ticketNo = getText(row, colIndex.ticketNo);
	const commitNo = getText(row, colIndex.commitNo);
	const commitInfo = getText(row, colIndex.commitInfo);
	const taskStatus = getText(row, colIndex.taskStatus);
	const demandLevel = getText(row, colIndex.demandLevel);
	const plannedFinish = getText(row, colIndex.plannedFinish);
	const defectDetector = getText(row, colIndex.defectDetector);
	const defectTime = getText(row, colIndex.defectTime);
	const defectDepartment = getText(row, colIndex.defectDepartment);


	return {
		registerDate,
		category,
		taskContent,
		productType,
		projectName,
		productId,
		regDate,
		ticketNo,
		commitNo,
		commitInfo,
		taskStatus,
		demandLevel,
		plannedFinish,
		defectDetector,
		defectTime,
		defectDepartment,
		key: [regDate, category, taskContent, ticketNo, commitNo].join('|'),
	};
}

function isNoCommitDefect(category) {
	return category === '程序缺陷（无提交）';
}

function isInvalidDefect(category) {
	return category.includes('无效');
}

function isDefectCategory(category) {
	return category.includes('缺陷') && category !== '缺陷转需求' && !isNoCommitDefect(category);
}
function isDemandCategory(category) {
	return category.includes('需求') && category !== '缺陷转需求' && !category.startsWith('代码迁移-');
}

function formatDefectSourceInfo(record) {
	const parts = [
		`缺陷引出人:${record.defectDetector || '未填写'}`,
		`缺陷部门:${record.defectDepartment || '未填写'}`,
		`缺陷时间:${record.defectTime || '未填写'}`,
	];
	return `【${parts.join(' / ')}】`;
}

function formatBaseLine(record, options = {}) {
	const { includeDefectSourceInfo = false } = options;
	const tags = [];
	if (record.productId) tags.push(`【${record.productType}：${record.productId}】`);
	if (record.projectName) tags.push(`【${record.projectName}】`);
	tags.push(`【${record.category || '未分类'}】`);
	if (record.demandLevel && record.category.includes('需求')) {
		tags.push(`【${record.demandLevel}】`);
	}
	if (record.taskStatus && record.category.includes('需求')) {
		tags.push(`【${record.taskStatus}】`);
	}

	const content = record.taskContent || record.commitInfo || '暂无内容';
	const suffixParts = [];
	if (record.ticketNo) suffixParts.push(record.ticketNo);
	if (record.commitNo) suffixParts.push(`提交:${record.commitNo}`);
	if (!record.ticketNo && !record.commitNo && record.productId) {
		suffixParts.push(record.productId);
	}

	const suffix = suffixParts.length > 0 ? `【${suffixParts.join(' / ')}】` : '';
	const line = `${tags.join('')}${content}${suffix}`;
	// 仅在需要展示缺陷来源信息的场景（例如日报），且为缺陷类，且任务为开发完成时，拼接缺陷引出信息
	if (
		includeDefectSourceInfo &&
		isDefectCategory(record.category) &&
		completedTaskStatuses.has(record.taskStatus)
	) {
		return `${line}${formatDefectSourceInfo(record)}`;
	}

	return line;
}

function formatCommitLine(record) {
	const tags = ['【代码提交】'];
	if (record.productId) tags.unshift(`【${record.productType}：${record.productId}】`);
	if (record.projectName) tags.splice(1, 0, `【${record.projectName}】`);
	const content = record.commitInfo || record.taskContent || '暂无提交说明';
	const suffixParts = [];
	if (record.commitNo) suffixParts.push(record.commitNo);
	if (record.ticketNo) suffixParts.push(record.ticketNo);
	const suffix = suffixParts.length > 0 ? `【${suffixParts.join(' / ')}】` : '';
	return `${tags.join('')}${content}${suffix}`;
}

function formatReviewLine(record) {
	const tags = ['【代码评审】'];
	if (record.productId) tags.unshift(`【${record.productType}：${record.productId}】`);
	if (record.projectName) tags.splice(1, 0, `【${record.projectName}】`);
	const content = record.taskContent || record.commitInfo || '完成代码评审流程';
	const suffix = record.ticketNo ? `【${record.ticketNo}】` : '';
	return `${tags.join('')}${content}${suffix}`;
}

function formatNoCommitDefectLine(record) {
	const label = record.category || '问题';
	const problem = record.taskContent || '暂无内容';
	const reason = record.commitInfo || '暂无';
	return `${label}：${problem}  原因：${reason}`;
}

function formatInProgressDemand(record) {
	const tags = [];
	if (record.productId) tags.push(`【${record.productType}：${record.productId}】`);
	if (record.projectName) tags.push(`【${record.projectName}】`);
	tags.push(`【${record.category || '未分类'}】`);
	tags.push('【开发中】');
	if (record.demandLevel) tags.push(`【${record.demandLevel}】`);

	const content = record.taskContent || record.commitInfo || '暂无内容';
	const suffixParts = [];
	if (record.ticketNo) suffixParts.push(record.ticketNo);
	if (record.commitNo) suffixParts.push(`提交:${record.commitNo}`);
	const suffix = suffixParts.length > 0 ? `【${suffixParts.join(' / ')}】` : '';

	return `${tags.join('')}${content}${suffix}（进度80%）`;
}

function formatOtherLine(record, label) {
	const tags = [`【${label}】`];
	if (record.productId) tags.unshift(`【${record.productType}：${record.productId}】`);
	if (record.projectName) tags.splice(1, 0, `【${record.projectName}】`);
	const content = record.taskContent || record.commitInfo || label;
	const suffixParts = [];
	if (record.ticketNo) suffixParts.push(record.ticketNo);
	if (record.commitNo) suffixParts.push(record.commitNo);
	const suffix = suffixParts.length > 0 ? `【${suffixParts.join(' / ')}】` : '';
	return `${tags.join('')}${content}${suffix}`;
}

function pushUnique(list, record, formatter) {
	list.push({
		key: record.key,
		date: record.regDate,
		plannedFinish: record.plannedFinish,
		text: formatter(record),
		projectName: record.projectName,
		productType: record.productType,
		productId: record.productId,
		category: record.category,
		defectDetector: record.defectDetector,
		ticketNo: record.ticketNo,
		taskStatus: record.taskStatus,
	});
}

function filterCompleted(items) {
	return items.filter((item) => completedTaskStatuses.has(item.taskStatus));
}

function sortByDate(items) {
	return items.sort((a, b) => {
		const aDate = parseDate(a.date);
		const bDate = parseDate(b.date);
		if (!aDate || !bDate) return a.text.localeCompare(b.text, 'zh-CN');
		return aDate - bDate;
	});
}

function sortByPlannedFinishPriority(items) {
	return items.sort((a, b) => {
		const aPlannedFinish = parseDate(a.plannedFinish);
		const bPlannedFinish = parseDate(b.plannedFinish);

		if (aPlannedFinish && bPlannedFinish) {
			const plannedDiff = aPlannedFinish - bPlannedFinish;
			if (plannedDiff !== 0) {
				return plannedDiff;
			}
		} else if (aPlannedFinish || bPlannedFinish) {
			return aPlannedFinish ? -1 : 1;
		}

		const aDate = parseDate(a.date);
		const bDate = parseDate(b.date);
		if (aDate && bDate) {
			const dateDiff = aDate - bDate;
			if (dateDiff !== 0) {
				return dateDiff;
			}
		} else if (aDate || bDate) {
			return aDate ? -1 : 1;
		}

		return a.text.localeCompare(b.text, 'zh-CN');
	});
}

function buildSectionList(items, indent = '    ', sorter = sortByDate, a8InfoMap = null) {
	if (!items.length) return `${indent}暂无\n`;
	return (
		sorter(items)
			.map((item, index) => {
				let text = item.text;
				// 追加 A8 处理人信息（仅当 a8InfoMap 存在且 item 有 ticketNo 时）
				if (a8InfoMap && item.ticketNo) {
					const a8Info = a8InfoMap.get(item.ticketNo);
					const handlerText = formatHandlerInfo(a8Info);
					if (handlerText) {
						text = `${text} ${handlerText}`;
					}
				}
				return `${indent}${index + 1}. ${text}`;
			})
			.join('\n') + '\n'
	);
}

function collectUniqueItems(...groups) {
	const map = new Map();
	groups.flat().forEach((item) => {
		if (!map.has(item.key)) {
			map.set(item.key, item);
		}
	});
	return Array.from(map.values());
}

/**
 * 将未完成工作按项目归类拆为「项目对接」与「开发工作」两组
 * @param {Array} items - nextPlanItems（已 collectUniqueItems 去重）
 * @returns {{ dockingItems: Array, devItems: Array }}
 */
function groupNextPlanItems(items) {
	const dockingItems = [];
	const devItems = [];
	for (const item of items) {
		if (matchProject(item.projectName)) {
			dockingItems.push(item);
		} else {
			devItems.push(item);
		}
	}
	return { dockingItems, devItems };
}

/**
 * 参考周报模板（7 列表格版）：
 * 称呼语 → 一、本周开发工作内容 → 两行加粗统计概览 → 1.需求 / 2.缺陷 7 列表格
 * 列：序号 | 事项类型 | 单号 | 核心内容 | 处理状态 | 备注 | 来源
 */
function buildWeekReportMarkdown(reportData) {
	const startDate = reportData.startDate || new Date();
	const endDate = reportData.endDate || startDate;
	const nowHour = new Date().getHours();
	const greetTime = nowHour < 12 ? '上午好' : nowHour < 18 ? '下午好' : '晚上好';

	const pendingDemands = reportData.pendingDemands || [];
	const completedDemands = reportData.completedDemands || [];
	const pendingDefects = reportData.pendingDefects || [];
	const completedDefects = reportData.completedDefects || [];

	const countToSolve = (list) => list.filter((r) => String(r.status || '').includes('待解决')).length;
	const toSolveDefect = countToSolve(pendingDefects);
	const toSolveDemand = countToSolve(pendingDemands);

	const headers = ['序号', '事项类型', '单号', '核心内容', '处理状态', '备注', '来源'];

	const buildRow = (row, kindLabel, isPending, idx) => {
		let coreContent = String(row.title || '').trim();
		const tag = String(row.productName || row.projectName || '').trim();
		if (coreContent && tag && !coreContent.startsWith('【')) {
			coreContent = `【${tag}】${coreContent}`;
		}
		let statusText = '已完成';
		if (isPending) {
			statusText = (String(row.status || '').includes('待解决') || kindLabel === '缺陷') ? '待解决' : '进行中';
		}
		const proposeDt = parseDateTime(row.proposeTime);
		const sourceText = proposeDt && proposeDt >= startDate && proposeDt <= endDate
			? '本周新增'
			: '往期遗留';
		return [idx, kindLabel, row.ticketNo || '', coreContent, statusText, row.remark || '', sourceText];
	};

	const buildSectionTable = (pendingList, completedList, kindLabel) => {
		const all = [
			...pendingList.map((r) => ({ r, pending: true })),
			...completedList.map((r) => ({ r, pending: false })),
		];
		if (!all.length) return '暂无';
		const rows = all.map((entry, i) => buildRow(entry.r, kindLabel, entry.pending, i + 1));
		return buildMarkdownTable(headers, rows);
	};

	let markdown = '';
	markdown += `尊敬的领导，${greetTime}：\n\n`;
	markdown += '一、本周开发工作内容：\n\n';
	const cutoffDate = endDate > new Date() ? new Date() : endDate;
	markdown += `**截止${cutoffDate.getMonth() + 1}月${cutoffDate.getDate()}号，目前缺陷剩余待办${pendingDefects.length}个，待解决${toSolveDefect}个；待办需求${pendingDemands.length}个，待解决${toSolveDemand}个。**\n`;
	markdown += `**本周共处理需求 ${completedDemands.length} 个、缺陷 ${completedDefects.length} 个**\n\n`;
	markdown += '1.需求\n';
	markdown += `${buildSectionTable(pendingDemands, completedDemands, '需求')}\n\n`;
	markdown += '2.缺陷\n';
	markdown += `${buildSectionTable(pendingDefects, completedDefects, '缺陷')}\n`;

	return markdown;
}

function normalizeA8Row(item, isPending) {
	const ticketNo = String(item.ticketNo || '').trim();
	const key = ticketNo || String(item.affairId || item.title || '');
	const kind = item.kind === 'demand' || (!item.kind && ticketNo.startsWith('KFXQ')) ? 'demand' : 'defect';
	return {
		key,
		kind,
		isPending: Boolean(isPending),
		ticketNo,
		projectName: item.projectName || '',
		productName: item.productName || '',
		title: item.title || '',
		solver: USER_NAME || item.solver || '',
		proposer: item.proposer || '',
		proposeTime: item.proposeTime || '',
		planFinishTime: item.planFinishTime || '',
		demandLevel: item.demandLevel || '',
		riskWarning: item.riskWarning || '',
		status: item.status || item.affairNodeName || '',
		remark: item.remark || '',
		dealTime: item.dealTime || '',
		affairId: item.affairId || '',
	};
}

function formatA8ListText(row, isPending) {
	const tags = [`【${row.kind === 'demand' ? '需求' : '缺陷'}】`];
	if (row.projectName) tags.push(`【${row.projectName}】`);
	if (isPending && row.status) tags.push(`【${row.status}】`);
	let line = `${tags.join('')}${row.title || '暂无内容'}`;
	if (row.ticketNo) line += `【${row.ticketNo}】`;
	if (isPending) {
		line += row.planFinishTime ? `【计划完成:${row.planFinishTime}】` : '【计划完成:未填写】';
	}
	return line;
}

function dedupeA8Rows(rows) {
	const map = new Map();
	for (const row of rows) {
		if (!map.has(row.key)) map.set(row.key, row);
	}
	return Array.from(map.values());
}

/**
 * 将 A8 待办 + 已办原始数据整理为日报/周报通用数据结构
 * - 待完成 / 待解决：当前全部待办（按单号去重）
 * - 已完成：处理时间 dealTime 落在统计周期内的已办（若该单当前又回到本人待办，则归入待办，不重复计入已完成）
 */
function buildA8ReportData(type, targetDate, workOrderData) {
	const refDate = targetDate || new Date();
	const { startDate, endDate } = getDateRange(type, refDate);
	const { startDate: monthStartDate } = getDateRange('month', refDate);
	const raw = workOrderData || {};

	const pendingRows = dedupeA8Rows((raw.pending || []).map((it) => normalizeA8Row(it, true)));
	const pendingKeys = new Set(pendingRows.map((r) => r.key));

	const completedRaw = (raw.done || []).filter((it) => {
		const dt = parseDateTime(it.dealTime);
		if (!dt || dt < startDate || dt > endDate) return false;
		const key = String(it.ticketNo || it.affairId || it.title || '');
		return !pendingKeys.has(key);
	});
	const completedRows = dedupeA8Rows(completedRaw.map((it) => normalizeA8Row(it, false)));

	const pendingDemands = pendingRows.filter((r) => r.kind === 'demand');
	const pendingDefects = pendingRows.filter((r) => r.kind === 'defect');
	const completedDemands = completedRows.filter((r) => r.kind === 'demand');
	const completedDefects = completedRows.filter((r) => r.kind === 'defect');

	const toListItem = (row) => ({
		key: row.key,
		date: row.dealTime || row.proposeTime,
		plannedFinish: row.planFinishTime,
		text: formatA8ListText(row, false),
		projectName: row.projectName,
		ticketNo: row.ticketNo,
		taskStatus: '任务完成',
		defectDetector: row.proposer,
	});
	const toPendingItem = (row) => ({
		key: row.key,
		date: row.proposeTime,
		plannedFinish: row.planFinishTime,
		text: formatA8ListText(row, true),
		projectName: row.projectName,
		productType: '',
		productId: '',
		ticketNo: row.ticketNo,
		taskStatus: '进行中',
	});

	const demands = completedDemands.map(toListItem);
	const ppDefects = completedDefects.filter((r) => /^QXWT-/i.test(r.ticketNo)).map(toListItem);
	const nonPpDefects = completedDefects.filter((r) => !/^QXWT-/i.test(r.ticketNo)).map(toListItem);
	const nextPlanItems = [...pendingDemands, ...pendingDefects].map(toPendingItem);

	// 月度需求进度：按本月已办中的需求单去重计数 + 当前待办需求数
	const monthDoneDemandKeys = new Set();
	for (const it of raw.done || []) {
		const dt = parseDateTime(it.dealTime);
		if (!dt || dt < monthStartDate || dt > endDate) continue;
		const kind = it.kind || (String(it.ticketNo || '').startsWith('KFXQ') ? 'demand' : 'defect');
		if (kind !== 'demand') continue;
		monthDoneDemandKeys.add(String(it.ticketNo || it.affairId || it.title));
	}

	return {
		type,
		startDate,
		endDate,
		pendingDemands,
		completedDemands,
		pendingDefects,
		completedDefects,
		demands,
		defectToDemands: [],
		ppDefects,
		nonPpDefects,
		ppInvalidDefects: [],
		nonPpInvalidDefects: [],
		noCommitDefects: [],
		commits: [],
		reviews: [],
		migrations: [],
		packs: [],
		achievedItems: [...demands, ...ppDefects, ...nonPpDefects],
		nextPlanItems,
		inProgressDemands: pendingDemands.map(toPendingItem),
		monthlyDemandProgress: {
			month: monthStartDate.getMonth() + 1,
			completedCount: monthDoneDemandKeys.size,
			inProgressCount: pendingDemands.length,
		},
	};
}

/**
 * 从 A8 已办/待办提取报告数据
 * @param {string} type 'day' | 'week' | 'month'
 * @param {Date} [targetDate] 目标日期，默认今天
 * @param {Object} [options] { workOrderData, fetchWorkOrderList }（测试注入用）
 */
async function extractDeveloperReportData(type, targetDate, options = {}) {
	const refDate = targetDate || new Date();
	const { startDate, endDate } = getDateRange(type, refDate);
	const { startDate: monthStartDate } = getDateRange('month', refDate);

	const opts = options && typeof options === 'object' ? options : {};
	let workOrderData = opts.workOrderData;
	if (!workOrderData) {
		const fetcher = opts.fetchWorkOrderList || fetchWorkOrderList;
		// 日报只需当天已办，减少表单详情请求；周报/月报拉取本月已办以计算月度需求进度
		const fetchStart = type === 'day' ? startDate : monthStartDate;
		workOrderData = await fetcher({
			startTime: formatDateTimeParam(fetchStart, false),
			endTime: formatDateTimeParam(endDate, true),
		});
	}
	return buildA8ReportData(type, refDate, workOrderData);
}

function mdCell(value) {
	return String(value === undefined || value === null ? '' : value)
		.replace(/\|/g, '/')
		.replace(/\r?\n/g, ' ')
		.trim();
}

function buildMarkdownTable(headers, rows) {
	const lines = [
		`| ${headers.map(mdCell).join(' | ')} |`,
		`| ${headers.map(() => '---').join(' | ')} |`,
	];
	for (const row of rows) {
		lines.push(`| ${row.map(mdCell).join(' | ')} |`);
	}
	return lines.join('\n');
}

function buildGroupRows(items, groupLabel, rowBuilder) {
	const label = `${groupLabel}(${items.length})`;
	if (!items.length) {
		const cells = rowBuilder(null, '');
		cells[0] = label;
		return [cells];
	}
	return items.map((item, index) => {
		const cells = rowBuilder(item, index + 1);
		cells[0] = index === 0 ? label : '';
		return cells;
	});
}

/**
 * 按参考模板生成日报 Markdown：
 * 一、今日开发工作内容（1、需求表；2、缺陷表 + 缺陷日报统计行）
 * 二、其他 / 三、风险预警 / 四、月度绩效任务
 */
function buildDayReportMarkdown(reportData) {
	const startDate = reportData.startDate || new Date();
	const pendingDefects = reportData.pendingDefects || [];
	const completedDefects = reportData.completedDefects || [];

	return buildNewTemplateMarkdown(reportData, {
		sectionTitle: '一、今日开发工作内容：',
		summaryLine: (sd) =>
			`缺陷日报(${formatISODate(sd)}): 待解决 ${pendingDefects.length} 个，已完成 ${completedDefects.length} 个。`,
		monthlyTaskText: '暂无',
	});
}

/**
 * 新版日报/周报共用的表格模板渲染
 */
function buildNewTemplateMarkdown(reportData, options) {
	const startDate = reportData.startDate || new Date();
	const endDate = reportData.endDate || startDate;
	const pendingDemands = reportData.pendingDemands || [];
	const completedDemands = reportData.completedDemands || [];
	const pendingDefects = reportData.pendingDefects || [];
	const completedDefects = reportData.completedDefects || [];

	const demandHeaders = [
		'类别', '序号', 'A8工单', '项目', '工单标题', '解决人',
		'提出人', '提出时间', '计划完成时间', '需求等级', '风险预警', '状态',
	];
	const demandRows = [
		...buildGroupRows(pendingDemands, '待完成', (it, idx) => [
			'', idx, it ? it.ticketNo : '', it ? it.projectName : '', it ? it.title : '',
			it ? it.solver : '', it ? it.proposer : '', it ? it.proposeTime : '',
			it ? it.planFinishTime : '', it ? it.demandLevel : '', it ? it.riskWarning : '',
			it ? it.status : '',
		]),
		...buildGroupRows(completedDemands, '已完成', (it, idx) => [
			'', idx, it ? it.ticketNo : '', it ? it.projectName : '', it ? it.title : '',
			it ? it.solver : '', it ? it.proposer : '', it ? it.proposeTime : '',
			it ? it.planFinishTime : '', it ? it.demandLevel : '', it ? it.riskWarning : '',
			it ? it.status : '',
		]),
	];

	const defectHeaders = ['类别', '序号', 'A8工单', '项目', '工单标题', '解决人', '提出人', '提出时间', '备注'];
	const defectRows = [
		...buildGroupRows(pendingDefects, '待解决', (it, idx) => [
			'', idx, it ? it.ticketNo : '', it ? it.projectName : '', it ? it.title : '',
			it ? it.solver : '', it ? it.proposer : '', it ? it.proposeTime : '', it ? it.remark : '',
		]),
		...buildGroupRows(completedDefects, '已完成', (it, idx) => [
			'', idx, it ? it.ticketNo : '', it ? it.projectName : '', it ? it.title : '',
			it ? it.solver : '', it ? it.proposer : '', it ? it.proposeTime : '', it ? it.remark : '',
		]),
	];

	const riskMap = new Map();
	for (const row of [...pendingDemands, ...completedDemands, ...pendingDefects, ...completedDefects]) {
		if (row.riskWarning && !riskMap.has(row.key)) riskMap.set(row.key, row);
	}
	const riskItems = Array.from(riskMap.values());

	let markdown = '';
	markdown += `${options.sectionTitle}\n`;
	markdown += '1、需求\n';
	markdown += `${buildMarkdownTable(demandHeaders, demandRows)}\n\n`;
	markdown += '2、缺陷\n';
	markdown += `${options.summaryLine(startDate, endDate, pendingDefects.length, completedDefects.length)}\n`;
	markdown += `${buildMarkdownTable(defectHeaders, defectRows)}\n\n`;

	markdown += '二、其他\n';
	const otherItems = reportData.otherItems || [];
	if (otherItems.length > 0) {
		markdown += buildSectionList(otherItems, '', (list) => list);
	} else {
		markdown += '暂无\n';
	}
	markdown += '\n三、风险预警\n';
	if (riskItems.length > 0) {
		markdown += buildSectionList(
			riskItems.map((r) => ({ text: `【${r.ticketNo || r.kind}】${r.projectName}：${r.title}（风险预警：${r.riskWarning}）` })),
			'',
		);
	} else {
		markdown += '暂无\n';
	}
	markdown += '\n四、月度绩效任务\n';
	markdown += `${options.monthlyTaskText || '暂无'}\n`;

	return markdown;
}

function buildReportMarkdown(type, reportData, a8InfoMap = null) {
	if (type === 'day') {
		return buildDayReportMarkdown(reportData);
	}
	if (type === 'week') {
		return buildWeekReportMarkdown(reportData, a8InfoMap);
	}

	const periodLabel = type === 'day' ? '今日' : type === 'week' ? '本周' : '本月';
	const nextPlanLabel = type === 'day' ? '明日' : type === 'week' ? '下周' : '下月';
	const achievedItems = collectUniqueItems(reportData.achievedItems);
	const nextPlanItems = collectUniqueItems(reportData.nextPlanItems);
	// const { dockingItems, devItems } = groupNextPlanItems(nextPlanItems);
	// 进行中的需求按计划完成日期排序，取前2条作为需求板块的备选
	const topInProgressDemands = sortByPlannedFinishPriority([...reportData.inProgressDemands]).slice(0, 2);

	let markdown = '';
	markdown += `一、${periodLabel}工作内容：\n`;
	markdown += `    1、需求开发：\n`;
	const completedDemands = filterCompleted([...reportData.demands, ...reportData.defectToDemands]);
	markdown += buildSectionList(completedDemands.length > 0 ? completedDemands : topInProgressDemands, '      ');
	markdown += `    2、缺陷修复\n`;
	markdown += `       2.1（pp缺陷）\n`;
	markdown += buildSectionList(filterCompleted([...reportData.ppDefects, ...reportData.ppInvalidDefects]), '          ');
	markdown += `       2.2（非pp缺陷）\n`;
	markdown += buildSectionList(filterCompleted([...reportData.nonPpDefects, ...reportData.nonPpInvalidDefects]), '          ');

	markdown += `二、其他：\n`;
	const otherItems = filterCompleted(collectUniqueItems(
		reportData.noCommitDefects,
		reportData.migrations,
		reportData.packs,
	));
	if (otherItems.length > 0) {
		markdown += buildSectionList(otherItems, '    ');
	} else {
		markdown += `    暂无\n`;
	}

	markdown += `三、${getChineseMonth(reportData.startDate.getMonth() + 1)}月月度任务\n`;
	markdown += `    暂无。\n`;

	markdown += `四、风险预警：\n`;
	markdown += `    暂无。\n\n`;

	markdown += `五、Playwright：\n`;
	markdown += `    暂无。\n\n`;

	markdown += `六、${periodLabel}工作目标是否达成:\n`;
	markdown += buildSectionList(achievedItems, '    ');

	markdown += `七、${nextPlanLabel}工作计划：\n`;
	// if (dockingItems.length === 0 && devItems.length === 0) {
	if (nextPlanItems.length === 0) {
		markdown += `    暂无\n`;
	} else {
		// if (dockingItems.length > 0) {
		// 	markdown += `    项目对接：\n`;
		// 	markdown += buildSectionList(dockingItems, '      ', sortByPlannedFinishPriority, a8InfoMap);
		// }
		// if (devItems.length > 0) {
		// 	markdown += `    开发工作：\n`;
		// 	markdown += buildSectionList(devItems, '      ', sortByPlannedFinishPriority, a8InfoMap);
		// }
		markdown += buildSectionList(nextPlanItems, '      ', sortByPlannedFinishPriority, a8InfoMap);
	}

	return markdown;
}

function buildOutputFilePath(type, startDate, endDate) {
	const dataDir = path.join(process.cwd(), 'data');
	if (!fs.existsSync(dataDir)) {
		fs.mkdirSync(dataDir, { recursive: true });
	}

	const pad = (value) => String(value).padStart(2, '0');
	const start = `${startDate.getFullYear()}${pad(startDate.getMonth() + 1)}${pad(startDate.getDate())}`;
	const end = `${endDate.getFullYear()}${pad(endDate.getMonth() + 1)}${pad(endDate.getDate())}`;
	const dateStr = type === 'day' ? start : `${start}-${end.slice(-2)}`;

	return path.join(
		dataDir,
		`工作${REPORT_TYPE_MAP[type]}--${DEPARTMENT}--${USER_NAME}--${dateStr}.md`,
	);
}

async function generateReport(type, targetDate) {
	if (!REPORT_TYPE_MAP[type]) {
		throw new Error('类型错误，请使用 day、week 或 month');
	}

	const reportData = await extractDeveloperReportData(type, targetDate);
	if (!reportData) {
		throw new Error('未获取到 A8 工作数据');
	}

	const markdown = buildReportMarkdown(type, reportData, null);
	const filePath = buildOutputFilePath(type, reportData.startDate, reportData.endDate);
	fs.writeFileSync(filePath, markdown, 'utf-8');

	console.log(`✅ ${REPORT_TYPE_MAP[type]}生成成功: ${filePath}`);
	console.log(`📅 统计周期: ${formatDateCN(reportData.startDate)} ~ ${formatDateCN(reportData.endDate)}`);
	console.log(
		`📊 数据来源 A8：需求待完成 ${reportData.pendingDemands.length} / 已完成 ${reportData.completedDemands.length}，` +
		`缺陷待解决 ${reportData.pendingDefects.length} / 已完成 ${reportData.completedDefects.length}`,
	);

	return filePath;
}

async function generatePerformanceStats(type, targetDate) {
	if (!REPORT_TYPE_MAP[type]) {
		throw new Error('类型错误，请使用 day、week 或 month');
	}

	const reportData = await extractDeveloperReportData(type, targetDate);
	if (!reportData) {
		return null;
	}

	return {
		startDate: reportData.startDate,
		endDate: reportData.endDate,
		demandCount: reportData.demands.length,
		ppDefectCount: reportData.ppDefects.length,
		nonPpDefectCount: reportData.nonPpDefects.length,
		commitCount: reportData.commits.length,
		reviewCount: reportData.reviews.length,
		migrationCount: reportData.migrations.length,
		packCount: reportData.packs.length,
		totalCount:
			reportData.demands.length +
			reportData.ppDefects.length +
			reportData.nonPpDefects.length +
			reportData.commits.length +
			reportData.reviews.length +
			reportData.migrations.length +
			reportData.packs.length,
	};
}

if (require.main === module) {
	(async () => {
		const args = process.argv.slice(2);
		const type = args[0] || 'week';
		const dateArg = args[1];

		let targetDate = null;
		if (dateArg) {
			const [year, month, day] = dateArg.split('-').map(Number);
			targetDate = new Date(year, month - 1, day);
			if (isNaN(targetDate.getTime())) {
				console.error('❌ 日期格式错误，请使用 YYYY-MM-DD 格式');
				process.exit(1);
			}
		}

		await generateReport(type, targetDate);
		process.exit(0);
	})().catch((err) => {
		console.error('❌ 执行失败:', err);
		process.exit(1);
	});
}

module.exports = {
	generateReport,
	generatePerformanceStats,
	extractDeveloperReportData,
	buildA8ReportData,
	buildDayReportMarkdown,
	// 共享函数（供 generate-project-email.js 等脚本复用）
	getColumnIndexMap,
	buildRecord,
	parseDate,
	parseDateTime,
	isDateInRange,
	getText,
	formatDateCN,
	allowedTaskStatuses,
	completedTaskStatuses,
	groupNextPlanItems,
	buildReportMarkdown,
	buildWeekReportMarkdown,
	formatNoCommitDefectLine,
	filterCompleted,
};
