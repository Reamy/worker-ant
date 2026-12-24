/**
 * zx_20261222_4 B3（G4）：推广发布账本工具 `promotion_ledger`。
 *
 * 单工具三动作：append（记一条发布）/ list（查最近记录）/ week（生成周账并可写 next_focus）。
 * 真源在 `core/promotion-ledger.ts`（零 electron 依赖）；本文件只做薄壳、审计与错误信封。
 * 纪律：未采集的指标留空（null）→ 汇总显示「无数据」，绝不补 0；不落任何密钥/账号/正文。
 */
import { jsonSchema } from 'ai';
import type { ToolDeps } from './deps.js';
import { recordAudit } from '../audit-log.js';
import {
  appendPromotionPost,
  buildWeekReport,
  listPromotionPosts,
  updatePromotionPost,
  PROMOTION_PLATFORM_IDS,
} from '../promotion-ledger.js';
import { scanPromotionCopy } from '../promotion-guard.js';

export const PROMOTION_TOOL_NAMES = ['promotion_ledger'] as const;
export const PROMOTION_CHECK_TOOL_NAME = 'promotion_check' as const;

function audit(deps: ToolDeps, action: 'promotion.ledger.append' | 'promotion.ledger.update' | 'promotion.ledger.week', targetId: string, detail: Record<string, unknown>): void {
  try {
    recordAudit(deps.db as never, {
      actorKind: 'local',
      actorRef: deps.taskId,
      action,
      targetType: 'promotion',
      targetId,
      detail,
    });
  } catch {
    /* 审计失败不阻断动作 */
  }
}

interface PromotionLedgerArgs {
  action?: 'append' | 'list' | 'update' | 'week' | string;
  id?: string;
  platform?: string;
  title?: string;
  url?: string;
  published_at?: string;
  screenshot_path?: string;
  reads?: number;
  interactions?: number;
  leads?: number;
  form?: string;
  paid?: number;
  faq_top3?: string[];
  note?: string;
  since?: string;
  until?: string;
  limit?: number;
  week_start?: string;
  next_focus?: string;
}

export function promotionTools(deps: ToolDeps) {
  const dataDirOf = (): string => String(deps.ctx.dataDir ?? '').trim();

  return {
    promotion_ledger: {
      description:
        '记录/查询/回写推广发布与周账（本地 <dataDir>/promotion/ JSONL）。action=append：记一条发布（platform 取 toutiao/wechat/zhihu/juejin/jike/baijiahao/other；url 需 https；published_at 缺省当前 UTC；reads/interactions/leads/paid 未采集请留空，不补 0；form=形态（微头条/图文/长文/回答/专栏/短帖/评论区更新等，≤40 字）；faq_top3=高频问题 Top 3（字符串数组 ≤3 项，各 ≤80 字））；action=update：按 id 或 url 二选一回写已发布帖子的后续指标（reads/interactions/leads/paid/faq_top3/note/screenshot_path/form；不改 platform/title/url/published_at/created_at；不新增行，不虚增发布数；写回 metrics_at UTC）；list：列最近记录（可按 platform/since/until/limit）；week：生成指定 UTC 周（周一~周日，缺省本周）周账（按平台聚合 + top5 + 11 列逐条 Markdown：日期/平台/标题/形态/链接/阅读/互动/报名/付费/高频问题 Top 3/备注 + 下周只改哪一件事），可传 next_focus「下周只改哪一件事」并持久化；Markdown 同时落 <dataDir>/promotion/weekly/<week_start>.md 并在回包返回 markdown_path。',
      parameters: jsonSchema({
        type: 'object' as const,
        properties: {
          action: { type: 'string', enum: ['append', 'list', 'update', 'week'], description: 'append | list | update | week' },
          id: { type: 'string', description: 'update 定位二选一：帖子的 id（promo-…）' },
          platform: { type: 'string', description: `平台：${PROMOTION_PLATFORM_IDS.join(' / ')}（或中文名）` },
          title: { type: 'string', description: 'append 必填：标题（≤200 字）' },
          url: { type: 'string', description: 'append 必填：已发布链接（https）' },
          published_at: { type: 'string', description: 'append 可选：发布时间（ISO；缺省当前 UTC）' },
          screenshot_path: { type: 'string', description: 'append 可选：截图路径（≤500 字）' },
          reads: { type: 'number', description: 'append 可选：阅读/曝光（非负整数；未采集留空）' },
          interactions: { type: 'number', description: 'append 可选：互动/评论（非负整数；未采集留空）' },
          leads: { type: 'number', description: 'append 可选：报名/线索（非负整数；未采集留空）' },
          form: { type: 'string', description: 'append 可选：形态（微头条/图文/长文/回答/专栏/短帖/评论区更新等，≤40 字）' },
          paid: { type: 'number', description: 'append 可选：付费数（非负整数；未采集留空，不补 0）' },
          faq_top3: { type: 'array', items: { type: 'string' }, description: 'append 可选：高频问题 Top 3（最多 3 项，每项 ≤80 字）' },
          note: { type: 'string', description: 'append 可选：备注（≤500 字）' },
          since: { type: 'string', description: 'list 可选：起始日期 YYYY-MM-DD（UTC）' },
          until: { type: 'string', description: 'list 可选：结束日期 YYYY-MM-DD（UTC）' },
          limit: { type: 'number', description: 'list 可选：返回条数上限（缺省 100，上限 5000）' },
          week_start: { type: 'string', description: 'week 可选：周一 YYYY-MM-DD（UTC）；缺省本周' },
          next_focus: { type: 'string', description: 'week 可选：下周只改哪一件事（写入 weeks.jsonl，后写覆盖前写）' },
        },
        required: ['action'],
      }),
      execute: async (args: PromotionLedgerArgs) => {
        const dataDir = dataDirOf();
        if (!dataDir) return JSON.stringify({ ok: false, error: '数据目录不可用，无法读写推广账本' });
        const action = String(args.action ?? '');
        if (action === 'append') {
          const r = appendPromotionPost(dataDir, args);
          if (!r.ok) return JSON.stringify({ ok: false, error: r.error });
          audit(deps, 'promotion.ledger.append', r.post.id, {
            platform: r.post.platform, url: r.post.url, published_at: r.post.published_at,
            ...(r.post.form ? { form: r.post.form } : {}),
            ...(typeof r.post.paid === 'number' ? { paid: r.post.paid } : {}),
          });
          return JSON.stringify({ ok: true, post: r.post });
        }
        if (action === 'update') {
          const r = updatePromotionPost(dataDir, args);
          if (!r.ok) return JSON.stringify({ ok: false, error: r.error });
          audit(deps, 'promotion.ledger.update', r.post.id, {
            platform: r.post.platform, url: r.post.url,
            updated_fields: r.updated_fields, metrics_at: r.metrics_at,
          });
          return JSON.stringify({ ok: true, post: r.post, updated_fields: r.updated_fields, metrics_at: r.metrics_at });
        }
        if (action === 'list') {
          const r = listPromotionPosts(dataDir, {
            platform: args.platform, since: args.since, until: args.until, limit: args.limit,
          });
          if (!r.ok) return JSON.stringify({ ok: false, error: r.error });
          return JSON.stringify({ ok: true, posts: r.posts, bad_lines: r.bad_lines });
        }
        if (action === 'week') {
          const nextFocus = typeof args.next_focus === 'string' && args.next_focus.trim() ? args.next_focus : undefined;
          const r = buildWeekReport(dataDir, { week_start: args.week_start, next_focus: nextFocus });
          if (!r.ok) return JSON.stringify({ ok: false, error: r.error });
          audit(deps, 'promotion.ledger.week', r.summary.week_start, {
            week_start: r.summary.week_start, week_end: r.summary.week_end,
            posts: r.summary.totals.posts, next_focus: r.summary.next_focus,
          });
          return JSON.stringify({ ok: true, summary: r.summary });
        }
        return JSON.stringify({ ok: false, error: `不支持的动作：${action}（允许 append / list / update / week）` });
      },
    },
    promotion_check: {
      description:
        '发布前禁词/边界预检（只读，纯文本扫描）：检查越界/未实现承诺（自动发货、App Store 已上架、自动学会、零配置、保证最优、通用省 N%、未实现技术宣称等）与缺失边界说明（匿名统计 5 字段/可关/实例数≠下载数、Windows/Linux 未签名、Intel Mac 暂未、签发仍人工、隐私定义），并默认附带清单文本核对 warnings（首段 USP/定位、单一 CTA、知乎本人项目声明、疑似真实路径/密钥串）。否定语境（如「不是自动发货」「不承诺通用省 X%」）不误报。返回 { ok, errors, warnings, chars }；errors 非空时建议改稿后再发。',
      parameters: jsonSchema({
        type: 'object' as const,
        properties: {
          text: { type: 'string', description: '待发布文案/标题+正文全文' },
          platform: { type: 'string', description: '可选：目标平台（toutiao / wechat / zhihu / juejin / jike / baijiahao / other）' },
        },
        required: ['text'],
      }),
      execute: async (args: { text?: string; platform?: string }) => {
        const text = String(args?.text ?? '');
        if (!text.trim()) return JSON.stringify({ ok: false, error: 'text 必填', errors: [], warnings: [], chars: 0 });
        const r = scanPromotionCopy(text, { platform: args?.platform, checklist: true });
        return JSON.stringify(r);
      },
    },
  };
}
