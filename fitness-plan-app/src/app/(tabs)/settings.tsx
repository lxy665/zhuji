import { AppearanceSettings } from '@/components/AppearanceSettings';
import { GlassHighlight } from '@/components/GlassDecor';
import { errorMessage } from '@/lib/errors';
import { Ionicons } from '@expo/vector-icons';
import { nativeApplicationVersion } from 'expo-application';
import Constants, { ExecutionEnvironment } from 'expo-constants';
import * as Clipboard from 'expo-clipboard';
import { useRouter } from 'expo-router';
import React, { useEffect, useState } from 'react';
import { ActivityIndicator, Animated, AppState, LayoutAnimation, Linking, Platform, Pressable, View } from 'react-native';
import { useReducedMotion } from 'react-native-reanimated';

import {
  Badge,
  Button,
  Card,
  Chip,
  Divider,
  IconButton,
  Row,
  Screen,
  T,
  TextField,
  ToggleRow,
} from '@/components/ui';
import { pingAI } from '@/lib/ai';
import { useCloud } from '@/lib/cloudProvider';
import { todayStr } from '@/lib/date';
import { confirmDialog, notify } from '@/lib/dialog';
import { pickTextFile, shareTextFile } from '@/lib/files';
import { sampleFitplan } from '@/lib/fitplan';
import { BODY_PARTS } from '@/lib/library';
import { ensureNotificationPermission, hasExactReminderPermission, openExactReminderSettings, sendReminderCheck } from '@/lib/notifications';
import { defaultReminderMinutes, getReminderPreferences, reminderPresets, validReminderMinutes } from '@/lib/reminderSchedule';
import { useApp } from '@/lib/store';
import { font, radius, space, useColors } from '@/theme';

const appVersion = Constants.executionEnvironment === ExecutionEnvironment.StoreClient
  ? Constants.expoConfig?.version
  : nativeApplicationVersion ?? Constants.expoConfig?.version;


function SettingRow({
  icon,
  title,
  description,
  onPress,
  right,
  danger,
}: {
  icon: keyof typeof Ionicons.glyphMap;
  title: string;
  description?: string;
  onPress?: () => void;
  right?: React.ReactNode;
  danger?: boolean;
}) {
  const c = useColors();
  return (
    <Pressable
      onPress={onPress}
      disabled={!onPress}
      style={({ pressed }) => ({
        flexDirection: 'row',
        alignItems: 'center',
        gap: space.sm,
        paddingVertical: 10,
        opacity: pressed && onPress ? 0.6 : 1,
      })}>
      <View
        style={{
          width: 32,
          height: 32,
          borderRadius: radius.pill,
          backgroundColor: danger ? c.dangerSoft : c.glass.optics?.selectedFill ?? c.primarySoft,
          alignItems: 'center',
          justifyContent: 'center',
        }}>
        {c.glass.optics ? <GlassHighlight pill /> : null}
        <Ionicons name={icon} size={17} color={danger ? c.danger : c.primary} />
      </View>
      <View style={{ flex: 1 }}>
        <T size={font.body} color={danger ? c.danger : c.text}>
          {title}
        </T>
        {description ? (
          <T size={font.tiny} color={c.textSecondary} style={{ marginTop: 1 }}>
            {description}
          </T>
        ) : null}
      </View>
      {right ?? (onPress ? <Ionicons name="chevron-forward" size={18} color={c.textMuted} /> : null)}
    </Pressable>
  );
}

function SettingsSection({
  icon,
  title,
  subtitle,
  right,
  children,
  defaultOpen = false,
}: {
  icon: keyof typeof Ionicons.glyphMap;
  title: string;
  subtitle?: string;
  right?: React.ReactNode;
  children: React.ReactNode;
  defaultOpen?: boolean;
}) {
  const c = useColors();
  const [open, setOpen] = useState(defaultOpen);
  const reduced = useReducedMotion();
  const [anim] = useState(() => new Animated.Value(defaultOpen ? 1 : 0));

  const toggle = () => {
    const next = !open;
    if (!reduced) LayoutAnimation.configureNext(LayoutAnimation.Presets.easeInEaseOut);
    setOpen(next);
    if (reduced) {
      anim.setValue(next ? 1 : 0);
      return;
    }
    Animated.timing(anim, {
      toValue: next ? 1 : 0,
      duration: 180,
      useNativeDriver: true,
    }).start();
  };

  const rotate = anim.interpolate({ inputRange: [0, 1], outputRange: ['0deg', '180deg'] });

  return (
    <Card style={{ padding: 0, overflow: 'hidden' }}>
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded: open }}
        aria-expanded={open}
        onPress={toggle}
        style={({ pressed }) => ({
          flexDirection: 'row',
          alignItems: 'center',
          gap: space.sm,
          padding: space.lg,
          opacity: pressed ? 0.7 : 1,
        })}>
        <View
          style={{
            width: 34,
            height: 34,
            borderRadius: radius.pill,
            backgroundColor: c.primarySoft,
            alignItems: 'center',
            justifyContent: 'center',
          }}>
          {c.glass.optics ? <GlassHighlight pill /> : null}
        <Ionicons name={icon} size={18} color={c.primary} />
        </View>
        <View style={{ flex: 1 }}>
          <T size={font.h3} weight="600">
            {title}
          </T>
          {subtitle ? (
            <T size={font.tiny} color={c.textSecondary} style={{ marginTop: 2 }} numberOfLines={1}>
              {subtitle}
            </T>
          ) : null}
        </View>
        {right}
        <Animated.View style={{ transform: [{ rotate }], marginLeft: 2 }}>
          <Ionicons name="chevron-down" size={18} color={c.textMuted} />
        </Animated.View>
      </Pressable>
      {open ? (
        <>
          <Divider />
          <View style={{ padding: space.lg, paddingTop: space.md, gap: space.md }}>{children}</View>
        </>
      ) : null}
    </Card>
  );
}

export default function SettingsScreen() {
  const c = useColors();
  const router = useRouter();
  const app = useApp();
  const cloud = useCloud();
  const syncRouter = useRouter();
  const { data, setSettings, applyFitplanText, exportBackup, importBackup, clearAll, deleteTemplate } = app;
  const settings = data.settings;
  const ai = settings.ai;
  const [busy, setBusy] = useState<string | null>(null);
  const [planText, setPlanText] = useState('');
  const [feedback, setFeedback] = useState('');
  const [feedbackType, setFeedbackType] = useState<'problem' | 'suggestion' | 'other'>('suggestion');

  const sendFeedback = async () => {
    const body = feedback.trim();
    if (body.length < 2) return;
    setBusy('feedback');
    try {
      await cloud.controller.sendFeedback(feedbackType, body);
      setFeedback('');
      notify('已提交反馈', '你可以继续使用铸己。');
    } catch (error) {
      notify('反馈提交失败', errorMessage(error, '请稍后重试'));
    } finally {
      setBusy(null);
    }
  };

  const template = sampleFitplan();
  const templateHead = template.slice(0, 340);
  const templatePreview =
    template.length <= 340
      ? template
      : `${templateHead.slice(0, Math.max(templateHead.lastIndexOf('\n'), 0))}\n…`;
  const promptText = `请按下面的 JSON 结构，为生成一份适合我的健身训练计划，只输出 JSON（不要 markdown 代码块）。
字段说明：
- workouts：训练模板，键名随意；每项包含 name（训练名称）、startTime（HH:mm）、items（动作列表）
- items[]：action（动作名称）、mode（reps 计次 / time 计时）、sets（组数）、reps（每组次数）、targetSec（每组目标秒数）、restSec（组间休息秒数）、weightKg（重量）、note（备注）
- schedule：日程，用 date（单日）、dates（多日）或 range + weekdays（周一到周日）指定；workout 填模板键名
- weekdays 支持 "mon"、"wed" 或 "周一"、"周三"

示例：
${template}`;

  const onImportPlan = () => {
    if (!planText.trim()) {
      notify('还没有内容', '先把计划 JSON 粘贴到上面的输入框。');
      return;
    }
    try {
      const summary = applyFitplanText(planText);
      const warn = summary.warnings.length
        ? `\n\n提示：\n${summary.warnings.slice(0, 3).join('\n')}${summary.warnings.length > 3 ? '\n…' : ''}`
        : '';
      notify(
        '导入成功',
        `计划：${summary.planName ?? '未命名'}\n新增 ${summary.added} 条日程，跳过重复 ${summary.skipped} 条\n共识别 ${summary.workoutCount} 个训练模板${warn}`
      );
      setPlanText('');
    } catch (e) {
      notify('导入失败', errorMessage(e));
    }
  };

  const copy = async (text: string, label: string) => {
    try {
      await Clipboard.setStringAsync(text);
      notify('已复制', label);
    } catch (e) {
      notify('复制失败', errorMessage(e));
    }
  };

  const onExportBackup = async () => {
    setBusy('backup');
    try {
      const r = await shareTextFile(`铸己备份-${todayStr()}.json`, exportBackup());
      if (r === 'downloaded') notify('已下载', '备份文件已保存到下载文件夹');
    } catch (e) {
      notify('导出失败', errorMessage(e));
    } finally {
      setBusy(null);
    }
  };

  const onRestoreBackup = async () => {
    const scope = cloud.controller.getScope();
    setBusy('restore');
    try {
      const picked = await pickTextFile();
      if (!picked) return;
      const ok = await confirmDialog(
        '恢复备份',
        '将用备份文件替换当前的训练计划、目标、训练记录、模板和设置等数据。确定继续吗？'
      );
      if (!ok) return;
      if (cloud.controller.getScope() !== scope) throw new Error('账号已切换，请重新选择备份');
      const count = await importBackup(picked.text);
      notify('恢复完成', `已恢复 ${count} 条训练安排`);
    } catch (e) {
      notify('恢复失败', errorMessage(e));
    } finally {
      setBusy(null);
    }
  };

  const [customLead, setCustomLead] = useState<string>();
  const [checkingReminder, setCheckingReminder] = useState(false);
  const exactAvailable = Platform.OS === 'android' && Number(Platform.Version) >= 31;
  const [exactAllowed, setExactAllowed] = useState<boolean>();
  const reminder = getReminderPreferences(settings);
  useEffect(() => {
    if (!exactAvailable) return;
    const read = () => { void hasExactReminderPermission().then(setExactAllowed).catch(() => setExactAllowed(undefined)); };
    read();
    const subscription = AppState.addEventListener('change', state => { if (state === 'active') read(); });
    return () => subscription.remove();
  }, [exactAvailable]);

  const updateReminder = (presets: number[], custom: number | undefined, customEnabled: boolean) => {
    const next = { reminderPresetMinutes: presets, reminderCustomMinutes: custom, reminderCustomEnabled: customEnabled };
    const selected = getReminderPreferences(next).minutes;
    setSettings({ ...next, reminderMinutes: selected[0] ?? defaultReminderMinutes });
  };
  const saveCustomLead = () => {
    const minutes = Number(customLead);
    if (customLead && validReminderMinutes(minutes)) {
      updateReminder(reminder.presets, minutes, true);
      setCustomLead(undefined);
    }
  };
  const leadLabel = (minutes: number) => minutes === 0 ? '开始时' : '提前 ' + minutes + ' 分钟';
  const explainPermission = async () => {
    if (Platform.OS === 'web') {
      notify('请在手机 App 中使用训练提醒');
      return;
    }
    if (await confirmDialog('请允许通知', '需要在系统设置中允许铸己发送通知，并开启「训练提醒」频道。', '打开设置')) {
      await Linking.openSettings();
    }
  };
  const onToggleReminders = async (value: boolean) => {
    if (!value) {
      setSettings({ remindersEnabled: false });
      return;
    }
    try {
      if (!await ensureNotificationPermission()) {
        await explainPermission();
        return;
      }
      setSettings({ remindersEnabled: true });
    } catch {
      notify('提醒设置未完成', '请稍后重试。');
    }
  };
  const checkReminder = async () => {
    if (checkingReminder) return;
    setCheckingReminder(true);
    try {
      if (await sendReminderCheck()) notify('已安排一条试发提醒', '可以回到手机桌面，查看通知是否出现。');
      else await explainPermission();
    } catch {
      notify('提醒试发失败', '请检查系统通知设置后重试。');
    } finally {
      setCheckingReminder(false);
    }
  };

  const onTestAI = async () => {
    setBusy('ai');
    try {
      const reply = await pingAI(cloud.controller.aiConfig(ai));
      notify('连接成功', `DeepSeek 回复：${reply}`);
    } catch (e) {
      notify('连接失败', errorMessage(e));
    } finally {
      setBusy(null);
    }
  };

  const onClearAll = async () => {
    const ok = await confirmDialog('清空所有数据', cloud.account ? '将删除此账号的训练安排并同步到其他设备，同时清空本机模板。' : '将删除全部训练安排和模板，此操作不可撤销。', '清空');
    if (!ok) return;
    clearAll();
    notify('已清空', '全部训练安排、模板、建议和对话已删除');
  };

  return (
    <Screen edges={['top', 'left', 'right']} contentStyle={{ gap: space.sm }}>
      <View style={{ marginTop: 6, marginBottom: space.xs }}>
        <T size={font.h1} weight="700">
          设置
        </T>
        <T size={font.small} color={c.textSecondary} style={{ marginTop: 2 }}>
          计划导入、AI 助教与数据备份
        </T>
      </View>

      <SettingsSection icon="person-circle-outline" title="账号" subtitle="头像、昵称与身体数据">
        <Button title="个人资料" onPress={() => router.push('/account')} variant="secondary" />
      </SettingsSection>

      <SettingsSection icon="cloud-outline" title="云同步" subtitle={cloud.account?.email ?? '当前为游客模式，数据保存在本机'}>
        <Button title={cloud.account ? '管理云同步' : '打开登录'} onPress={() => syncRouter.push('/cloud')} variant="secondary" />
      </SettingsSection>

      <SettingsSection icon="color-palette-outline" title="个性化" subtitle="主题与背景图片">
        <AppearanceSettings />
      </SettingsSection>

      {cloud.account ? <SettingsSection icon="chatbubble-outline" title="意见反馈" subtitle="提交时会附带当前 App 版本">
        <Row gap={space.sm}>
          {([['suggestion', '建议'], ['problem', '问题'], ['other', '其他']] as const).map(([key, title]) =>
            <Button key={key} title={title} variant={feedbackType === key ? 'primary' : 'secondary'} compact
              onPress={() => setFeedbackType(key)} />)}
        </Row>
        <TextField label="反馈内容" value={feedback} onChangeText={setFeedback} maxLength={2000} multiline />
        <Button title={busy === 'feedback' ? '正在提交' : '提交反馈'} disabled={busy === 'feedback' || feedback.trim().length < 2}
          onPress={() => void sendFeedback()} />
      </SettingsSection> : null}

      <SettingsSection
        icon="document-text-outline"
        title="导入计划"
        subtitle="粘贴计划 JSON，解析后写入日历">
        <TextField
          value={planText}
          onChangeText={setPlanText}
          multiline
          placeholder="在这里粘贴计划 JSON…"
          inputStyle={{ minHeight: 140 }}
        />
        <Row gap={space.sm}>
          <Button title="解析并导入" icon="download-outline" style={{ flex: 1 }} onPress={onImportPlan} />
          <Button
            title="清空"
            variant="secondary"
            compact
            onPress={() => setPlanText('')}
            disabled={!planText}
          />
        </Row>

        {!planText.trim() ? (
          <View style={{ gap: space.sm }}>
            <Divider />
            <T size={font.small} color={c.textSecondary}>
              输入框为空时，可以把下面这段示例发给大模型，让它按格式生成你的计划，再把结果粘贴回来。
            </T>
            <View style={{ backgroundColor: c.cardAlt, borderRadius: radius.md, padding: space.md }}>
              <T size={11} color={c.textSecondary} style={{ fontFamily: 'monospace', lineHeight: 16 }}>
                {templatePreview}
              </T>
            </View>
            <Row gap={space.sm}>
              <Button
                title="复制模板"
                variant="secondary"
                compact
                icon="copy-outline"
                style={{ flex: 1 }}
                onPress={() => void copy(template, '纯 JSON 模板已复制，可直接导入')}
              />
              <Button
                title="复制说明 + 提示词"
                variant="secondary"
                compact
                icon="chatbox-ellipses-outline"
                style={{ flex: 1 }}
                onPress={() => void copy(promptText, '说明和提示词已复制，可发给大模型')}
              />
            </Row>
            <T size={font.tiny} color={c.textMuted}>
              支持中英文键名；targetSec / restSec 可写秒数或 &quot;1:30&quot;；一次最多导入 2000 条日程。
            </T>
          </View>
        ) : null}
      </SettingsSection>

      <SettingsSection icon="cloud-outline" title="数据备份" subtitle="备份仍以文件形式保存，方便换机">
        <SettingRow
          icon="cloud-upload-outline"
          title="导出全部数据备份"
          description="包含训练安排、模板、AI 设置和建议（JSON）"
          onPress={busy ? undefined : onExportBackup}
          right={busy === 'backup' ? <ActivityIndicator size="small" color={c.primary} /> : undefined}
        />
        <Divider />
        <SettingRow
          icon="cloud-download-outline"
          title="从备份恢复"
          description="会覆盖当前数据，请谨慎操作"
          onPress={busy ? undefined : onRestoreBackup}
          right={busy === 'restore' ? <ActivityIndicator size="small" color={c.primary} /> : undefined}
        />
      </SettingsSection>

      <SettingsSection icon="notifications-outline" title="训练提醒" subtitle="在训练开始前收到本地通知">
        <ToggleRow
          label="启用训练提醒"
          description="按计划开始时间提前提醒"
          value={settings.remindersEnabled}
          onValueChange={onToggleReminders}
        />
        <View>
          <T size={font.small} color={c.textSecondary} style={{ marginBottom: 8 }}>
            提前多久提醒（可多选）
          </T>
          <Row gap={6} style={{ flexWrap: 'wrap' }}>
            {reminderPresets.map(minutes => <Chip key={minutes} label={minutes + ' 分钟'}
              active={reminder.presets.includes(minutes)}
              onPress={() => updateReminder(reminder.presets.includes(minutes)
                ? reminder.presets.filter(value => value !== minutes) : [...reminder.presets, minutes],
                reminder.custom, reminder.customEnabled)} />)}
            {reminder.custom !== undefined ? <Chip label={'自定义 · ' + leadLabel(reminder.custom)}
              active={reminder.customEnabled} onPress={() => updateReminder(reminder.presets, reminder.custom, !reminder.customEnabled)} /> : null}
            <Chip label={reminder.custom === undefined ? '添加自定义' : '编辑自定义'} active={customLead !== undefined}
              onPress={() => setCustomLead(String(reminder.custom ?? defaultReminderMinutes))} />
          </Row>
        </View>
        {customLead !== undefined ? <Row style={{ alignItems: 'flex-end' }}>
          <TextField label="提前分钟数" value={customLead} keyboardType="number-pad" maxLength={5} suffix="分钟"
            onChangeText={text => setCustomLead(text.replace(/[^0-9]/g, ''))} style={{ flex: 1 }} />
          <Button title="保存" compact disabled={!customLead || !validReminderMinutes(Number(customLead))} onPress={saveCustomLead} />
        </Row> : <T size={font.small} color={c.textSecondary}>
          {reminder.minutes.length ? reminder.minutes.map(leadLabel).join('、') : '请选择提醒时间'}
        </T>}
        {exactAvailable ? <ToggleRow label="开启准时提醒"
          description="允许按选定时间提醒，关闭后可能延迟。"
          value={exactAllowed === true} onValueChange={() => void openExactReminderSettings()
            .catch(() => notify('无法打开准时提醒设置'))} /> : null}
        {Platform.OS === 'android' ? <View style={{ gap: 6 }}>
          <T weight="700" size={font.small}>锁屏和关闭后台后接收提醒</T>
          <T size={font.small} color={c.textSecondary}>
            在手机系统设置中允许「铸己」发送通知，并开启「训练提醒」通知类别。
          </T>
          <T size={font.small} color={c.textSecondary}>
            在「铸己」的耗电管理中选择「完全允许后台行为」或「不受限制」。
          </T>
          <T size={font.small} color={c.textSecondary}>
            如果划掉 App 后收不到提醒，请在系统设置或手机管家中搜索「自启动管理」，开启「铸己」的自启动。部分机型把它叫作「自动启动」。
          </T>
          <Button compact title="打开手机设置" variant="ghost"
            onPress={() => void Linking.openSettings().catch(() => notify('请在手机系统设置里打开铸己的应用详情'))} />
        </View> : null}
        {Platform.OS !== 'web' ? <Button title="试发提醒" variant="secondary" disabled={checkingReminder}
          onPress={() => void checkReminder()} /> : null}
      </SettingsSection>

      <SettingsSection
        icon="sparkles-outline"
        title="AI 助教"
        subtitle="读取计划与统计、对话修改训练"
        right={
          <Badge
            label={ai.enabled && (cloud.account || ai.apiKey) ? '已启用' : '未启用'}
            tone={ai.enabled && (cloud.account || ai.apiKey) ? 'success' : 'neutral'}
          />
        }>
        <ToggleRow
          label="启用 AI 助教"
          description="会把训练计划与统计摘要发送给 DeepSeek，不含身份信息"
          value={ai.enabled}
          onValueChange={(v) => setSettings({ ai: { ...ai, enabled: v } })}
        />
        {!cloud.account ? <>
        <TextField
          label="API Key"
          value={ai.apiKey}
          onChangeText={(v) => setSettings({ ai: { ...ai, apiKey: v } })}
          placeholder="sk-…"
          secureTextEntry
          autoCapitalize="none"
          autoCorrect={false}
        />
        <TextField
          label="Base URL"
          value={ai.baseUrl}
          onChangeText={(v) => setSettings({ ai: { ...ai, baseUrl: v } })}
          placeholder="https://api.deepseek.com"
          autoCapitalize="none"
          autoCorrect={false}
        />
        <TextField
          label="模型"
          value={ai.model}
          onChangeText={(v) => setSettings({ ai: { ...ai, model: v } })}
          placeholder="deepseek-chat"
          autoCapitalize="none"
          autoCorrect={false}
        />
        <ToggleRow
          label="自动建议"
          description="训练完成后、每周日或打开 App 时自动生成一条建议"
          value={ai.autoSuggest}
          onValueChange={(v) => setSettings({ ai: { ...ai, autoSuggest: v } })}
        />
        <Row gap={space.sm}>
          <Button
            title="测试连接"
            variant="secondary"
            compact
            icon="flash-outline"
            style={{ flex: 1 }}
            disabled={busy === 'ai' || !ai.apiKey}
            onPress={onTestAI}
          />
          <Button
            title="打开 AI 页"
            compact
            icon="sparkles-outline"
            style={{ flex: 1 }}
            onPress={() => router.push('/ai')}
          />
        </Row>
        <T size={font.tiny} color={c.textMuted}>
          Key 只保存在本机 AsyncStorage，不上传、不写进代码。关闭上方开关即可停止所有 AI 请求。
        </T>
        </> : null}
      </SettingsSection>

      <SettingsSection
        icon="albums-outline"
        title="模板库"
        subtitle={`${BODY_PARTS.map((p) => p.label).join('、')} · 共 ${data.library.length} 个动作`}>
        <Button
          title="打开模板库"
          icon="albums-outline"
          variant="secondary"
          onPress={() => router.push('/library')}
        />
      </SettingsSection>

      <SettingsSection
        icon="bookmark-outline"
        title="我的模板"
        subtitle="保存过的训练计划，可快速套用"
        right={<Badge label={`${data.templates.length} 个`} tone="neutral" />}>
        <View>
          {data.templates.length === 0 ? (
            <T size={font.small} color={c.textSecondary} style={{ paddingVertical: 6 }}>
              还没有模板。添加计划时勾选「保存为模板」即可。
            </T>
          ) : (
            data.templates.map((t, i) => (
              <View key={t.id}>
                {i > 0 ? <Divider /> : null}
                <Row style={{ paddingVertical: 10, justifyContent: 'space-between' }} gap={space.sm}>
                  <View style={{ flex: 1 }}>
                    <T size={font.body} weight="500" numberOfLines={1}>
                      {t.name}
                    </T>
                    <T size={font.tiny} color={c.textSecondary} style={{ marginTop: 1 }}>
                      {t.startTime} · {t.durationMin} 分钟 · {t.items.length} 个动作
                    </T>
                  </View>
                  <Button
                    title="套用"
                    compact
                    variant="secondary"
                    onPress={() => router.push({ pathname: '/plan/new', params: { templateId: t.id } })}
                  />
                  <IconButton
                    name="trash-outline"
                    size={18}
                    color={c.danger}
                    onPress={async () => {
                      const ok = await confirmDialog('删除模板', `确定删除「${t.name}」吗？`);
                      if (ok) deleteTemplate(t.id);
                    }}
                  />
                </Row>
              </View>
            ))
          )}
        </View>
      </SettingsSection>

      <SettingsSection
        icon="information-circle-outline"
        title="关于"
        subtitle={appVersion ? `铸己 · 版本 ${appVersion}` : '铸己'}>
        {process.env.EXPO_PUBLIC_ICP_FILING ? <SettingRow
          icon="document-text-outline"
          title={process.env.EXPO_PUBLIC_ICP_FILING}
          description="工信部备案查询"
          onPress={() => void Linking.openURL('https://beian.miit.gov.cn/').catch(() => notify('暂时无法打开工信部备案查询'))}
        /> : null}
        <SettingRow
          icon="trash-outline"
          title="清空所有数据"
          description="删除全部训练安排、模板、建议和对话"
          onPress={onClearAll}
          danger
        />
      </SettingsSection>

      <T size={font.tiny} color={c.textMuted} style={{ textAlign: 'center', marginTop: space.sm }}>
        训练前请充分热身，量力而行。
      </T>
    </Screen>
  );
}
