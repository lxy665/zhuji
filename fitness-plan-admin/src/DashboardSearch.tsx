import { useEffect, useRef } from 'react';
import { useLocation } from 'react-router';

export const settingsPanes = [['team', '管理员账号'], ['appearance', '界面显示']] as const;
export type SettingsPane = typeof settingsPanes[number][0];
export const operationsPanes = [['system', '系统状态'], ['feedback', '用户反馈'], ['audit', '操作日志']] as const;
export type OperationsPane = typeof operationsPanes[number][0];
export type SearchDestination = { path: string; label: string; target?: string; scope?: string; keywords?: string };

function targets(path: string, scope: string, titles: string[]): SearchDestination[] {
  return titles.map(label => ({ path, scope, label, target: label }));
}

export const dashboardDestinations: SearchDestination[] = [
  ...targets('/', '概览', [
    'App 用户总数', '期间新增用户', '首次实际训练用户', '实时在线人数', '注册增长', '首次训练转化', '训练用户',
    '实际训练场次', '期间打开 App', '首次训练后 7 天内再练', '训练频率分布', '按首次训练周看留存',
    '产品活跃', '功能使用', '日历到训练保存', '版本活跃分布', '训练回流趋势',
  ]),
  ...targets('/users', '用户', ['查找用户', 'App 用户']),
  { path: '/users/blocked', scope: '用户', label: '已拉黑邮箱', target: '已拉黑邮箱', keywords: '黑名单 解除拉黑' },
  ...targets('/training', '训练分析', [
    '实际训练场次', '有训练的用户', '单次时长中位数', '实际组数', '训练量补充', '实际训练趋势', '计划执行情况',
    '训练日历', '实际训练用时分布', '一周训练节奏', '实际训练日期间隔', '热门动作', '计划组数与实际组数', '肌群训练量', '个人纪录达成人数',
  ]),
  ...targets('/ai', 'AI 效果', [
    'AI 使用人数', '请求次数', '请求成功率', '已处理建议采纳率', '建议执行转化', '每日 AI 使用',
    '建议处理趋势', '建议类型与采纳', '请求耗时', '失败原因', '采纳前后对比', '目标推进', '排程表现', '排程耗时分布', '调整触发原因', '调整转化率', '方案比较运行', '方案最终选择',
  ]),
  ...targets('/challenges', '训练挑战', ['挑战列表']),
  ...targets('/settings', '设置 · 管理员账号', ['我的管理员账号', '双重验证', '添加管理员', '管理员与邀约']),
  { path: '/settings', scope: '设置 · 管理员账号', label: '修改密码', target: '修改密码' },
  { path: '/settings', scope: '设置 · 管理员账号', label: '找回其他管理员密码', target: '找回其他管理员密码' },
  ...targets('/operations?pane=system', '系统运维 · 系统状态', [
    '后端 API', '数据库', '近 24 小时接口错误率', '期间同步冲突', '最近 24 小时 API 错误', 'API 平均耗时', '同步质量趋势', '运行明细',
  ]),
  { path: '/operations?pane=feedback', scope: '系统运维', label: '用户反馈', target: 'App 用户反馈', keywords: 'App 用户反馈' },
  ...targets('/operations?pane=audit', '系统运维 · 操作日志', ['操作日志']),
  { path: '/operations?pane=system', scope: '系统运维', label: '系统状态' },
  ...targets('/settings?pane=appearance', '设置 · 界面显示', ['玻璃效果', '恢复默认值']),
].map(entry => ({
  ...entry,
  keywords: entry.label === '管理员与邀约' ? '管理员与邀请 成员 邀请链接'
    : entry.label === '按首次训练周看留存' ? '热力图 留存率'
    : entry.label === '玻璃效果' ? '液态玻璃 折射 模糊' : entry.keywords,
}));

export function SearchJump() {
  const location = useLocation();
  const section = useRef(location.pathname.split('/')[1]);
  useEffect(() => {
    const target = (location.state as { searchTarget?: string } | null)?.searchTarget;
    const currentSection = location.pathname.split('/')[1];
    const detailSelectors: Record<string, string> = { '#runtime': '.operations-card--runtime', '#records': '.operations-card--records' };
    const detailSelector = currentSection === 'operations' ? detailSelectors[location.hash] : undefined;
    const changedSection = section.current !== currentSection;
    section.current = currentSection;
    const content = document.querySelector('main.content');
    if ((!target && !detailSelector) || !content) {
      if (changedSection) window.scrollTo({ top: 0, behavior: 'instant' });
      return;
    }
    let frame = 0;
    let clearHighlight = 0;
    let highlighted: HTMLElement | undefined;
    const jump = () => {
      frame = 0;
      const element = detailSelector ? content.querySelector<HTMLElement>(detailSelector) :
        Array.from(content.querySelectorAll<HTMLElement>('[data-search-key]'))
          .find(candidate => candidate.dataset.searchKey === target && candidate.getClientRects().length);
      if (!element) return;
      observer.disconnect();
      highlighted = element;
      element.dataset.searchHighlight = '';
      if (element.tabIndex < 0) element.tabIndex = -1;
      element.focus({ preventScroll: true });
      element.scrollIntoView({ block: 'start', behavior: detailSelector && !matchMedia('(prefers-reduced-motion: reduce)').matches ? 'smooth' : 'instant' });
      clearHighlight = window.setTimeout(() => { delete element.dataset.searchHighlight; }, 1600);
    };
    const schedule = () => { if (!frame) frame = requestAnimationFrame(jump); };
    const observer = new MutationObserver(schedule);
    observer.observe(content, { subtree: true, childList: true, attributes: true, attributeFilter: ['data-focus-on'] });
    jump();
    return () => {
      cancelAnimationFrame(frame);
      clearTimeout(clearHighlight);
      observer.disconnect();
      if (highlighted) delete highlighted.dataset.searchHighlight;
    };
  }, [location.key, location.pathname, location.hash, location.state]);
  return null;
}
