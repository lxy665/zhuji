import { errorMessage } from '@/lib/errors';
import { useProductScreen } from '@/lib/product';
import { Ionicons } from '@expo/vector-icons';
import { useRouter } from 'expo-router';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Keyboard,
  Platform,
  ScrollView,
  View,
  type ScrollViewInstance,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { KeyboardViewport } from '@/components/KeyboardViewport';
import { GlassHighlight, GlassScene, useGlassDockInset } from '@/components/GlassDecor';

import {
  Badge,
  Button,
  Card,
  Chip,
  IconButton,
  Row,
  Segmented,
  T,
  TextField,
} from '@/components/ui';
import { runAgent } from '@/lib/ai';
import { formatDateCN } from '@/lib/date';
import { notify } from '@/lib/dialog';
import { describeOp } from '@/lib/ops';
import { useCloud } from '@/lib/cloudProvider';
import { useApp } from '@/lib/store';
import type { ChatMessage, Suggestion } from '@/lib/types';
import { font, radius, space, useColors } from '@/theme';

type Tab = 'chat' | 'inbox';

const EXAMPLES = ['本周练得怎么样？', '帮我把下周的卧推加 2.5kg', '肩有点痛，帮我调整推类动作', '生成一份每周三练的计划'];

function SuggestionCard({
  suggestion,
  onAccept,
  onIgnore,
  onDelete,
}: {
  suggestion: Suggestion;
  onAccept: () => void;
  onIgnore: () => void;
  onDelete: () => void;
}) {
  const c = useColors();
  const isNew = suggestion.status === 'new';
  const tone = suggestion.status === 'accepted' ? 'success' : suggestion.status === 'ignored' ? 'neutral' : 'primary';
  return (
    <Card style={{ gap: space.sm }}>
      <Row style={{ justifyContent: 'space-between' }}>
        <Row gap={6} style={{ flex: 1 }}>
          <Ionicons name="sparkles" size={15} color={c.primary} />
          <T size={font.small} weight="600" color={c.primary}>
            {formatDateCN(suggestion.createdAt.slice(0, 10))}
          </T>
        </Row>
        <Badge
          label={suggestion.status === 'accepted' ? '已接受' : suggestion.status === 'ignored' ? '已忽略' : '新建议'}
          tone={tone}
        />
      </Row>
      <T selectable size={font.h3} weight="700">
        {suggestion.title}
      </T>
      <T selectable size={font.small} color={c.textSecondary}>
        {suggestion.body}
      </T>
      {suggestion.summary ? (
        <View style={{ backgroundColor: c.cardAlt, borderRadius: radius.sm, padding: space.sm }}>
          <T selectable size={font.tiny} color={c.textSecondary}>
            计划调整：{suggestion.summary}
          </T>
        </View>
      ) : null}
      {isNew ? (
        <Row gap={space.sm}>
          <Button
            title={suggestion.ops?.length ? '接受并改计划' : '知道了'}
            compact
            style={{ flex: 1 }}
            onPress={onAccept}
          />
          <Button title="忽略" compact variant="secondary" style={{ flex: 1 }} onPress={onIgnore} />
        </Row>
      ) : (
        <Row gap={space.sm}>
          <T size={font.tiny} color={c.textMuted} style={{ flex: 1 }}>
            {suggestion.status === 'accepted' ? '已应用到训练计划' : '已忽略'}
          </T>
          <IconButton name="trash-outline" size={17} color={c.textMuted} accessibilityLabel={'删除建议：' + suggestion.title} onPress={onDelete} />
        </Row>
      )}
    </Card>
  );
}

export default function AIScreen() {
  useProductScreen('ai_open');
  const c = useColors();
  const router = useRouter();
  const { controller: cloud } = useCloud();
  const {
    data,
    addChat,
    markChatApplied,
    clearChat,
    applyPlanOps,
    canUndo,
    undo,
    newSuggestionCount,
    suggestionBusy,
    requestSuggestion,
    acceptSuggestion,
    ignoreSuggestion,
    dismissSuggestion,
  } = useApp();
  const ai = data.settings.ai;
  const configured = ai.enabled && (!!cloud.getScope() || !!ai.apiKey.trim());
  const [tab, setTab] = useState<Tab>('chat');
  const [input, setInput] = useState('');
  const [sending, setSending] = useState(false);
  const [dismissed, setDismissed] = useState<Set<string>>(new Set());
  const scrollRef = useRef<ScrollViewInstance>(null);
  const dockInset = useGlassDockInset();

  const scrollToEnd = () => {
    setTimeout(() => scrollRef.current?.scrollToEnd({ animated: true }), 80);
  };

  useEffect(() => {
    const show = Keyboard.addListener('keyboardDidShow', scrollToEnd);
    return () => show.remove();
  }, []);

  useEffect(() => {
    if (tab === 'chat') scrollToEnd();
  }, [tab, sending]);

  const chat = useMemo(() => data.chat, [data.chat]);
  const suggestions = useMemo(
    () => [...data.suggestions].reverse().sort((a, b) => a.createdAt.localeCompare(b.createdAt)),
    [data.suggestions]
  );
  const latestSuggestionId = suggestions.at(-1)?.id;
  useEffect(() => {
    if (tab !== 'inbox' || !latestSuggestionId) return;
    const timer = setTimeout(() => scrollRef.current?.scrollToEnd({ animated: true }), 80);
    return () => clearTimeout(timer);
  }, [tab, latestSuggestionId]);

  const send = async (textArg?: string) => {
    const text = (textArg ?? input).trim();
    if (!text || sending) return;
    if (!configured) {
      notify('AI 还没启用', '请到设置里填写 DeepSeek API Key 并打开开关。');
      return;
    }
    const requestScope = cloud.getScope();
    addChat('user', text);
    setInput('');
    setSending(true);
    try {
      const history = data.chat.slice(-12).map((m) => ({ role: m.role, content: m.content }));
      const result = await runAgent(cloud.aiConfig(ai), data, history, text);
      if (requestScope === cloud.getScope()) addChat('assistant', result.reply, result.pending?.ops);
    } catch (e) {
      if (requestScope === cloud.getScope()) addChat('assistant', `请求失败：${errorMessage(e)}`);
    } finally {
      setSending(false);
    }
  };

  const confirmOps = (msg: ChatMessage) => {
    if (!msg.ops?.length) return;
    const result = applyPlanOps(msg.ops);
    if (result.errors.length) notify('部分修改未生效', result.errors.slice(0, 3).join('\n'));
    if (result.applied > 0) {
      markChatApplied(msg.id);
      addChat('assistant', `已应用修改：${result.descriptions.join('；')}`);
      notify('已应用', '修改已生效，可在页面顶部撤销。');
    }
  };

  const onGenerate = async () => {
    if (!configured) {
      notify('AI 还没启用', '请到设置里填写 DeepSeek API Key 并打开开关。');
      return;
    }
    try {
      await requestSuggestion('manual');
    } catch (e) {
      notify('生成失败', errorMessage(e));
    }
  };

  return (
    <GlassScene style={{ flex: 1 }}>
      <SafeAreaView style={{ flex: 1 }} edges={['top']}>
      <KeyboardViewport>
        <View style={{ paddingHorizontal: space.lg, paddingTop: 6, gap: space.md }}>
          <Row style={{ justifyContent: 'space-between' }}>
            <View>
              <T size={font.h1} weight="700">
                AI 助教
              </T>
              <T size={font.small} color={c.textSecondary} style={{ marginTop: 2 }}>
                DeepSeek · 会先确认再改计划
              </T>
            </View>
            <IconButton name="settings-outline" size={22} onPress={() => router.push('/settings')} />
          </Row>

          {canUndo ? (
            <Card style={{ borderColor: c.warning, paddingVertical: 10 }}>
              <Row style={{ justifyContent: 'space-between' }}>
                <Row gap={6} style={{ flex: 1 }}>
                  <Ionicons name="alert-circle-outline" size={16} color={c.warning} />
                  <T size={font.small} color={c.warning} style={{ flex: 1 }}>
                    已应用 AI 修改，可以撤销
                  </T>
                </Row>
                <Button title="撤销" compact variant="secondary" onPress={undo} />
              </Row>
            </Card>
          ) : null}

          <Segmented<Tab>
            value={tab}
            onChange={setTab}
            options={[
              { label: `对话${chat.length ? ` · ${chat.length}` : ''}`, value: 'chat' },
              { label: `建议${newSuggestionCount ? ` · ${newSuggestionCount}` : ''}`, value: 'inbox' },
            ]}
          />
          {tab === 'inbox' ? (
            <Card style={{ gap: space.sm }}>
              <Row style={{ justifyContent: 'space-between' }}>
                <View style={{ flex: 1 }}>
                  <T size={font.small} weight="600">
                    建议收件箱
                  </T>
                  <T size={font.tiny} color={c.textSecondary} style={{ marginTop: 2 }}>
                    训练完成后和每周会自动生成，最多保留 3 条未读
                  </T>
                </View>
                <Button
                  title={suggestionBusy ? '生成中…' : '生成一条'}
                  compact
                  variant="secondary"
                  icon="sparkles-outline"
                  disabled={suggestionBusy || !configured}
                  onPress={() => void onGenerate()}
                />
              </Row>
            </Card>
          ) : null}
        </View>

        <View style={{ flex: 1, paddingBottom: tab === 'chat' && dockInset ? dockInset + space.xs : 0 }}>
          <ScrollView
            ref={scrollRef}
            style={{ flex: 1 }}
            contentContainerStyle={{
              paddingHorizontal: space.lg,
              paddingTop: space.md,
              paddingBottom: space.md + (tab === 'inbox' ? dockInset : 0),
              gap: space.md,
            }}
            keyboardShouldPersistTaps="handled"
            showsVerticalScrollIndicator={false}>
            {!configured ? (
              <Card style={{ gap: space.sm }}>
                <Row gap={8}>
                  <Ionicons name="key-outline" size={18} color={c.primary} />
                  <T size={font.h3} weight="600">
                    先接入你的 DeepSeek
                  </T>
                </Row>
                <T size={font.small} color={c.textSecondary}>
                  到设置里填写 API Key，打开「启用 AI 助教」。Key 只保存在本机；只有开启时才会把训练计划与统计摘要发送给
                  DeepSeek。
                </T>
                <Button title="去设置" icon="settings-outline" onPress={() => router.push('/settings')} />
              </Card>
            ) : null}

            {tab === 'chat' ? (
              <>
                {chat.length === 0 ? (
                  <Card style={{ gap: space.sm }}>
                    <T size={font.h3} weight="600">
                      从一个问题开始
                    </T>
                    <T size={font.small} color={c.textSecondary}>
                      我可以读你的计划和统计，也能在确认后修改组数、次数、重量和日期。
                    </T>
                    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginTop: 4 }}>
                      {EXAMPLES.map((e) => (
                        <Chip key={e} label={e} onPress={() => void send(e)} />
                      ))}
                    </View>
                  </Card>
                ) : null}

                {chat.map((m) => {
                  const isUser = m.role === 'user';
                  const showOps = !!m.ops?.length && !m.applied && !dismissed.has(m.id);
                  return (
                    <View key={m.id} style={{ alignItems: isUser ? 'flex-end' : 'flex-start' }}>
                      <View
                        style={{
                          maxWidth: '92%',
                          backgroundColor: isUser ? c.primarySoft : c.glass.surface,
                          borderRadius: radius.lg,
                          borderBottomLeftRadius: isUser ? radius.lg : radius.sm,
                          borderBottomRightRadius: isUser ? radius.sm : radius.lg,
                          borderWidth: 1,
                          borderColor: c.glass.edge,
                          paddingHorizontal: space.md,
                          paddingVertical: 10,
                        }}>
                        <GlassHighlight />
                        <T selectable size={font.body} style={{ lineHeight: 22 }}>
                          {m.content}
                        </T>
                      </View>
                      {showOps ? (
                        <Card style={{ gap: space.sm, marginTop: 6, width: '100%', borderColor: c.primary, backgroundColor: c.glass.dialogSurface }}>
                          <T size={font.small} weight="600" color={c.primary}>
                            待确认的修改
                          </T>
                          {m.ops!.map((op, i) => (
                            <T key={i} selectable size={font.tiny} color={c.textSecondary}>
                              · {describeOp(op, data.events)}
                            </T>
                          ))}
                          <Row gap={space.sm}>
                            <Button title="确认执行" compact style={{ flex: 1 }} onPress={() => confirmOps(m)} />
                            <Button
                              title="取消"
                              compact
                              variant="secondary"
                              style={{ flex: 1 }}
                              onPress={() => setDismissed((prev) => new Set(prev).add(m.id))}
                            />
                          </Row>
                        </Card>
                      ) : m.ops?.length && m.applied ? (
                        <Row gap={5} style={{ marginTop: 4 }}>
                          <Ionicons name="checkmark-circle" size={13} color={c.success} />
                          <T size={font.tiny} color={c.success}>
                            已应用
                          </T>
                        </Row>
                      ) : null}
                    </View>
                  );
                })}

                {sending ? (
                  <Row gap={8} style={{ paddingVertical: 6 }}>
                    <ActivityIndicator size="small" color={c.primary} />
                    <T size={font.small} color={c.textSecondary}>
                      正在思考…
                    </T>
                  </Row>
                ) : null}

                {chat.length > 0 ? (
                  <Row style={{ justifyContent: 'flex-end' }}>
                    <Button title="清空对话" compact variant="ghost" onPress={clearChat} />
                  </Row>
                ) : null}
              </>
            ) : (
              <>
                {suggestions.length === 0 ? (
                  <Card>
                    <T size={font.small} color={c.textSecondary}>
                      还没有建议。启用 AI 并完成一次训练后，建议会自动出现在这里；也可以点上面的「生成一条」。
                    </T>
                  </Card>
                ) : (
                  suggestions.map((s) => (
                    <SuggestionCard
                      key={s.id}
                      suggestion={s}
                      onAccept={() => {
                        const result = acceptSuggestion(s.id);
                        if (result.errors.length) notify('部分修改未生效', result.errors.slice(0, 3).join('\n'));
                        else notify('已接受', s.ops?.length ? '计划已更新，可撤销。' : '建议已标记为已读。');
                      }}
                      onIgnore={() => ignoreSuggestion(s.id)}
                      onDelete={() => dismissSuggestion(s.id)}
                    />
                  ))
                )}
              </>
              )}
          </ScrollView>

          {tab === 'chat' ? (
            <View
              style={{
                borderTopWidth: 1,
                borderTopColor: c.border,
                backgroundColor: c.glass.strong,
                paddingHorizontal: space.lg,
                paddingTop: space.sm,
                paddingBottom: space.sm,
              }}>
              <Row gap={space.sm} style={{ alignItems: 'flex-end' }}>
                <TextField
                  value={input}
                  onChangeText={setInput}
                  placeholder="问点什么，或让我改计划…"
                  multiline
                  editable={!sending}
                  style={{ flex: 1 }}
                  inputStyle={{ minHeight: 40, maxHeight: 110, paddingVertical: 10 }}
                />
                <IconButton
                  name="send"
                  size={22}
                  color={sending || !input.trim() ? c.textMuted : c.primary}
                  disabled={sending || !input.trim()}
                  onPress={() => void send()}
                />
              </Row>
            </View>
          ) : null}
        </View>
      </KeyboardViewport>
    </SafeAreaView>
    </GlassScene>
  );
}
