/**
 * zx_20261207_3 S3：把 `FirstScreenBar` 以**最坏内容**（值列两行 + act 因由行）静态渲染成
 * 独立 fixture HTML（内联 renderer 构建 CSS），供无头 Chrome 量 1440×900 下的真实高度/徽标数。
 * 只读组件与构建产物；不连 `data/` 真库、不启动工蚁主进程。
 */
import fs from 'node:fs';
import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { FirstScreenBar } from '../apps/worker-ant-desktop/renderer/src/components/task/FirstScreenBar.js';
import type { FirstScreenAnswer } from '../apps/worker-ant-desktop/src/main/core/task-first-screen.js';

const ROOT = path.join(__dirname, '..');
const assets = path.join(ROOT, 'apps/worker-ant-desktop/renderer/dist/assets');
const cssFile = fs.readdirSync(assets).filter((f) => f.endsWith('.css')).sort().pop();
if (!cssFile) throw new Error('renderer dist CSS 不在位');
const css = fs.readFileSync(path.join(assets, cssFile), 'utf-8');

// 最坏内容：三行值列都按 line-clamp-2 顶满 + act 因由独立一行（高度预算 128px 的场景）。
const answer: FirstScreenAnswer = {
  what: {
    // 约 170 字：在 1200px 内容宽、12px 字号下必触发 `line-clamp-2` 的两行上限（最坏高度场景）。
    text: '实现任务详情首屏三问条的可读性改造并补齐几何证据，这是一段会让值列达到两行上限的长文案，用于测量最坏高度；同时验证证据内联换行不再依赖鼠标悬停，且动作条的因由独立成行后仍不把首屏撑出 132px 的高度预算。为了避免文案过短只占一行，这里继续补充一些说明文字，使这一段在 1200px 的内容宽度下稳定折成两行，从而覆盖设计所声明的 128px 最坏情形。',
    evidence: 'S1 任务 · 证据随值列内联显示（不藏进 hover）',
  },
  where: {
    text: '正在执行第 12/24 步，已产出 3 个成果物；这里同样使用一段会让值列顶到两行上限的长文案：最近一次工具调用读取了方案文档并核对了四段名实、导航锚点、折叠头形状与段内块数，接下来的动作是完成收尾段的结构收折并补测首屏几何。为了覆盖两行场景，这一段也继续写到超过百字，确保在 1200px 宽度下折成两行。',
    evidence: '执行中',
  },
  needYou: {
    text: '需要你确认是否继续追加预算，并在确认后恢复任务继续执行剩余里程碑',
    reason: '预算已达项目上限的 100%，继续执行会暂停等待你的决定；这条因由独立成行，不再压进第三列小字',
    tone: 'act',
  },
  unknown: [],
};

const markup = renderToStaticMarkup(
  <FirstScreenBar answer={answer} execChip="本机执行" ledgerChip="账：真实累计" />,
);
const html = `<!doctype html><html><head><meta charset="utf-8"><style>${css}</style><style>html,body{margin:0;padding:0;background:#fff}body{width:1200px}</style></head><body>${markup}</body></html>`;
const out = process.argv[2] || '/tmp/first-screen-fixture.html';
fs.writeFileSync(out, html);
console.log(`fixture=${out} css=${cssFile} bytes=${html.length}`);
