const steps = [
  ['说清楚想练什么', '在 App 的「今日」点「帮我安排训练」，也可以手动创建目标。填写目标、可训练日、单次时长和器材。示例选择周一、周三、周五，每次 45 分钟。', '目标示例', [['目标', '建立全身力量基础'], ['训练日期', '周一 / 周三 / 周五'], ['时长与器材', '45 分钟 · 哑铃']]],
  ['看过日历，再确认', '生成训练方案后先查看日期和训练内容。需要时可以比较候选方案，选好以后确认加入日历。', '排程示例', [['周一', '全身力量'], ['周三', '上肢力量'], ['周五', '下肢力量']]],
  ['把实际做的每一组记下来', '在「今日」或「日历」打开训练，记录实际组数、次数和重量。结束后可在「统计」查看进度、热量估算和周报。', '训练记录示例', [['哑铃深蹲', '3 组 × 10 次'], ['哑铃卧推', '3 组 × 8 次'], ['训练状态', '已完成']]],
  ['按反馈调整后面的训练', '时间有变、漏训或感到疲劳时，查看后续训练的调整方案。先核对预览，再确认是否采用。', '调整示例', [['反馈', '周三无法训练'], ['可用调整', '将周三训练移到周四'], ['下一步', '预览并确认']]],
];

const buttons = [...document.querySelectorAll('[data-step]')];
const list = document.querySelector('#step-items');
const motion = window.matchMedia('(prefers-reduced-motion: reduce)');

function animateIn(element, offset) {
  if (motion.matches || !element.animate) return;
  for (const animation of element.getAnimations()) animation.cancel();
  element.animate([
    { opacity: .65, transform: 'translateY(' + offset + 'px)' },
    { opacity: 1, transform: 'translateY(0)' },
  ], { duration: 380, easing: 'cubic-bezier(.2,.7,.25,1)' });
}

if ('IntersectionObserver' in window) {
  const observer = new IntersectionObserver(entries => {
    for (const entry of entries) {
      if (!entry.isIntersecting) continue;
      observer.unobserve(entry.target);
      animateIn(entry.target, 11);
    }
  }, { threshold: .12 });
  for (const element of document.querySelectorAll('.detail-card, .tutorial-list li, .feature')) observer.observe(element);
}

for (const button of buttons) {
  button.addEventListener('click', () => {
    if (button.getAttribute('aria-pressed') === 'true') return;
    const [title, description, caption, rows] = steps[Number(button.dataset.step)];
    for (const item of buttons) item.setAttribute('aria-pressed', String(item === button));
    document.querySelector('#step-title').textContent = title;
    document.querySelector('#step-description').textContent = description;
    document.querySelector('#step-label').textContent = caption;
    list.replaceChildren(...rows.map(([key, value]) => {
      const row = document.createElement('li');
      const label = document.createElement('span');
      const content = document.createElement('strong');
      label.textContent = key;
      content.textContent = value;
      row.append(label, content);
      return row;
    }));
    animateIn(list, 7);
  });
}
