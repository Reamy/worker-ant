/**
 * MCP 工具注册完整性检查：`init_xxx_tools` 是否既被 import 又被调用。
 * 防止“只 import 但忘记在 lifespan 中注册调用”导致工具实际不可用的隐性未完成。
 *
 * zx_20261202_6 S1 收口注记：本函数从 `agent-executor.ts` 原样抽出（`R-75a` 执行体 <4000 行闸），
 * 行为逐字未变；`agent-executor.ts` 仍 re-export 同名符号，既有 `deps.ts` / 调用方无需改动。
 */
import fs from 'node:fs';
import path from 'node:path';

/** 返回缺失调用的 `init_xxx_tools` 函数名列表。 */
export function checkMCPRegistrationIntegrity(workingDir: string): string[] {
  const missing: string[] = [];
  try {
    const walk = (dir: string, depth: number): void => {
      if (depth > 4) return;
      let entries: fs.Dirent[] = [];
      try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
      for (const e of entries) {
        if (e.name.startsWith('.') || e.name === 'node_modules' || e.name === '__pycache__' || e.name === 'target' || e.name === 'dist' || e.name === '.git') continue;
        const full = path.join(dir, e.name);
        if (e.isDirectory()) walk(full, depth + 1);
        else if (e.name.endsWith('.py')) {
          try {
            const content = fs.readFileSync(full, 'utf-8');
            // 每个文件内 import 与调用必须成对；调用排除 def 定义（负向零宽断言）
            const imports = new Set<string>();
            const calls = new Set<string>();
            for (const m of content.matchAll(/from tools\.\w+ import (init_\w+_tools)/g)) imports.add(m[1]!);
            for (const m of content.matchAll(/(?<!def\s)(init_\w+_tools)\s*\(/g)) calls.add(m[1]!);
            for (const imp of imports) if (!calls.has(imp)) missing.push(imp);
          } catch { /* 单文件读取失败忽略 */ }
        }
      }
    };
    walk(workingDir, 0);
  } catch { /* 忽略 */ }
  return missing;
}
