import { describe, it, expect } from 'vitest';
import { orderByTaskPreference } from '../services/resource-matcher.js';

const pool = [
  { model_name: 'deepseek-v4-flash' },
  { model_name: 'glm-5.4' },
  { model_name: 'kimi-k3.1-pro' },
  { model_name: 'deepseek-v4-pro' },
  { model_name: 'unknown-model' },
];

describe('orderByTaskPreference (zx_20261219_2 S2)', () => {
  it('无参数时原样返回（零回归）', () => {
    expect(orderByTaskPreference(pool, {}).map((x) => x.model_name)).toEqual(pool.map((x) => x.model_name));
  });

  it('planning 类别把规划强模型排在 flash 之前，未评估靠后', () => {
    const out = orderByTaskPreference(pool, { strategy: 'capability-best', taskCategory: 'planning' }).map(
      (x) => x.model_name,
    );
    expect(out[0]).not.toBe('deepseek-v4-flash');
    expect(out.indexOf('glm-5.4')).toBeLessThan(out.indexOf('deepseek-v4-flash'));
    expect(out[out.length - 1]).toBe('unknown-model');
  });

  it('cost-optimal 不应用类别强度；但 preferredModels 仍优先', () => {
    expect(
      orderByTaskPreference(pool, { strategy: 'cost-optimal', taskCategory: 'planning' }).map((x) => x.model_name),
    ).toEqual(pool.map((x) => x.model_name));
    expect(
      orderByTaskPreference(pool, { strategy: 'cost-optimal', preferredModels: ['deepseek-v4-flash'] })[0]?.model_name,
    ).toBe('deepseek-v4-flash');
  });

  it('preferredModels 按传入顺序优先', () => {
    const out = orderByTaskPreference(pool, {
      strategy: 'capability-best',
      taskCategory: 'code',
      preferredModels: ['deepseek-v4-pro', 'glm-5.4'],
    }).map((x) => x.model_name);
    expect(out.slice(0, 2)).toEqual(['deepseek-v4-pro', 'glm-5.4']);
  });

  it('非法类别被忽略', () => {
    expect(orderByTaskPreference(pool, { taskCategory: 'bogus' }).map((x) => x.model_name)).toEqual(
      pool.map((x) => x.model_name),
    );
  });
});
