/**
 * zx_20261128_3 P4：任务动作的**画法**（图标/主按钮配色）——只影响呈现，不改 handler 语义。
 * 从 `TaskDetailPage` 抽出，保持页面行数预算（rr_zx_20261128_1 R7）。
 */
import type { ReactElement } from 'react';
import {
  Paperclip, Play, Pause, AlertTriangle, RotateCcw, MessageSquare, RefreshCw,
  Check, Archive, Trash2, CopyPlus,
} from 'lucide-react';
import type { TaskActionKey } from '../../lib/task-actions';

export const ACTION_ICON: Record<TaskActionKey, ReactElement> = {
  attach: <Paperclip className="w-3 h-3" />,
  execute: <Play className="w-3 h-3" />,
  pause: <Pause className="w-3 h-3" />,
  interrupt: <AlertTriangle className="w-3 h-3" />,
  resume: <RotateCcw className="w-3 h-3" />,
  requeue: <Play className="w-3 h-3" />,
  reply: <MessageSquare className="w-3 h-3" />,
  inject: <MessageSquare className="w-3 h-3" />,
  retry: <RefreshCw className="w-3 h-3" />,
  rerun: <RotateCcw className="w-3 h-3" />,
  complete: <Check className="w-3 h-3" />,
  archive: <Archive className="w-3 h-3" />,
  delete: <Trash2 className="w-3 h-3" />,
  create_from_original: <CopyPlus className="w-3 h-3" />,
};

export const PRIMARY_TONE: Partial<Record<TaskActionKey, string>> = {
  execute: 'bg-ok hover:bg-ok',
  pause: 'bg-warn hover:bg-warn',
  resume: 'bg-accent hover:bg-accent/90',
  retry: 'bg-accent hover:bg-accent/90',
  requeue: 'bg-warn hover:bg-warn',
  inject: 'bg-accent hover:bg-accent',
};
