/**
 * zx_20261203_4 S5：题面快照 stale 的页面状态（从 TaskDetailPage 抽出，守住 R7 行数闸）。
 * main 已做只读派生；本 hook 只保存并在每次 `task:get` 后应用，不在渲染层重算。
 */
import { useState } from 'react';

export interface SchemeDocStaleView {
  stale: boolean;
  docPath: string;
  docMtime: string;
  taskCreatedAt: string;
}

export function useSchemeDocStale(): {
  schemeDocStale: SchemeDocStaleView | null;
  applySchemeDocStale: (data: unknown) => void;
} {
  const [schemeDocStale, setSchemeDocStale] = useState<SchemeDocStaleView | null>(null);
  const applySchemeDocStale = (data: unknown): void => {
    setSchemeDocStale((data as { schemeDocStale?: SchemeDocStaleView | null } | null)?.schemeDocStale ?? null);
  };
  return { schemeDocStale, applySchemeDocStale };
}
