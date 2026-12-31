import type { PlanComparison } from './planComparison';
import type { SharedPlan, SharePlacement, ShareCopyResult } from './planSharing';
import type { GuidedGoal, Message, Schedule, ScheduleResult, Slot } from './planning';
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as SecureStore from 'expo-secure-store';
import { Platform } from 'react-native';

import { ApiError, appVersion, cloudBase, request, type Account, type Tokens } from './cloudApi';
import {
  acknowledge, emptyWorkspace, importEvents, mergePage, replaceEvents, resolveEntry,
  cloudSettings, sectionNames, type RemoteRecord, type SectionKind, type SectionPayload, type ServerSection, type Workspace,
} from './cloudState';
import { uid } from './date';
import type { AISettings, AppData, PlanEvent } from './types';

export type ProductEvent =
  | 'app_open' | 'calendar_open' | 'workout_open' | 'workout_saved' | 'plan_open' | 'plan_created'
  | 'library_open' | 'library_changed' | 'report_open' | 'ai_open' | 'ai_generate' | 'ai_suggested'
  | 'ai_accepted' | 'ai_ignored' | 'ai_applied' | 'ai_executed' | 'sync_ok' | 'sync_failed' | 'sync_conflict' | 'adjustment_started';
type Category = 'manual' | 'auto' | 'reschedule' | 'movement' | 'volume' | 'weight' | 'other' | 'manual_adjustment' | 'scheduled_review' | 'recent_training';
export function productId(): string {
  return globalThis.crypto?.randomUUID?.() ?? 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (character) => {
    const value = Math.floor(Math.random() * 16);
    return (character === 'x' ? value : (value & 3) | 8).toString(16);
  });
}

function canonical(value: unknown): string {
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
  if (value && typeof value === 'object') {
    return '{' + Object.entries(value).filter(([, item]) => item !== undefined).sort(([a], [b]) => a.localeCompare(b))
      .map(([key, item]) => JSON.stringify(key) + ':' + canonical(item)).join(',') + '}';
  }
  return JSON.stringify(value);
}

type Credentials = { base: string; account: Account; tokens: Tokens };
type View = {
  loaded: boolean;
  saved?: Account[];
  adding?: boolean;
  suggestedEmail?: string;
  readonly base: string;
  account?: Account;
  guest?: boolean;
  goToToday?: boolean;
  workspace?: Workspace;
  needsLogin?: boolean;
  sessionReplaced?: boolean;
  syncing?: boolean;
  message?: string;
};

const credentialKey = 'fitplan.cloud.credentials';
const guestKey = 'fitplan.guest.selected';
const scope = (creds: Credentials) => creds.base + ':' + creds.account.id;
const keyFor = (creds: Credentials) => 'fitplan.cloud.v1:' + scope(creds);
const mutationId = () => uid('sync');
const describe = (error: unknown) => {
  if (!(error instanceof ApiError) || !error.status) return '连接中断，待同步操作已保存在本机';
  return error.status >= 500 && error.requestId ? error.message + '\n请求编号 ' + error.requestId : error.message;
};

export function comparisonUnavailable(error: unknown) {
  return error instanceof ApiError && (error.status === 0 || error.status === 404 || error.status === 429 || error.status >= 500);
}

export class CloudController {
  private view: View = { loaded: false, base: cloudBase };
  private listeners = new Set<() => void>();
  private credentials?: Credentials;
  private writes = Promise.resolve();
  private vaultWrites = Promise.resolve();
  private task?: AbortController;
  private refresh?: Promise<Tokens>;
  private timer?: ReturnType<typeof setTimeout>;

  getSnapshot = () => this.view;
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };
  getScope = () => this.credentials ? scope(this.credentials) : '';

  private render(patch: Partial<View>) {
    this.view = { ...this.view, ...patch };
    this.listeners.forEach((listener) => listener());
  }

  private persist(workspace: Workspace): Promise<void> {
    const key = keyFor(this.credentials!);
    const save = this.writes.catch(() => {}).then(() => AsyncStorage.setItem(key, JSON.stringify(workspace)));
    this.writes = save;
    void save.catch(() => this.render({ message: '本机存储写入失败，当前修改尚未持久保存' }));
    this.render({ workspace });
    return save;
  }

  private async vault(value?: Credentials) {
    if (Platform.OS === 'web') return;
    const save = this.vaultWrites.catch(() => {}).then(() =>
      value ? SecureStore.setItemAsync(credentialKey, JSON.stringify(value)) : SecureStore.deleteItemAsync(credentialKey)
    );
    this.vaultWrites = save;
    await save;
  }

  private switching = false;
  private async saveList(list: Account[]) {
    const keep = list.slice(0, 4);
    await SecureStore.setItemAsync('fitplan.saved', JSON.stringify(keep));
    this.render({ saved: keep });
    for (const item of list.slice(4)) await SecureStore.deleteItemAsync('fitplan.saved.' + item.id);
  }

  async forget(item: Account) {
    await SecureStore.deleteItemAsync('fitplan.saved.' + item.id);
    await this.saveList((this.view.saved ?? []).filter(a => a.id !== item.id));
  }

  addAccount = (suggestedEmail = '') => this.render({ adding: true, suggestedEmail });
  cancelAdd = () => this.render({ adding: false, suggestedEmail: undefined });

  async switchTo(item: Account) {
    if (this.switching || this.view.syncing || this.view.account?.id === item.id) return;
    this.switching = true;
    try {
      const token = await SecureStore.getItemAsync('fitplan.saved.' + item.id);
      if (!token) throw new ApiError(401, '请重新登录');
      const tokens = await request<Tokens>(cloudBase, '/auth/refresh', { body: { refresh_token: token } });
      await SecureStore.setItemAsync('fitplan.saved.' + item.id, tokens.refresh_token);
      const account = await request<Account>(cloudBase, '/users/me', { token: tokens.access_token });
      if (account.id !== item.id) throw new ApiError(401, '请重新登录');
      await this.activate({ base: cloudBase, tokens, account }, true);
    } catch (error) {
      if (!(error instanceof ApiError && [401,403].includes(error.status))) throw error;
      await this.forget(item);
      this.addAccount(item.email);
    } finally { this.switching = false; }
  }

  private async activate(creds: Credentials, goToToday = false) {
    if (goToToday && Platform.OS !== 'web') {
      await this.refresh?.catch(() => {});
      const old = this.credentials;
      const list = (this.view.saved ?? []).filter(a => a.id !== creds.account.id && a.id !== old?.account.id);
      if (old && old.account.id !== creds.account.id && !this.view.needsLogin) {
        await SecureStore.setItemAsync('fitplan.saved.' + old.account.id, old.tokens.refresh_token);
        list.unshift(old.account);
      }
      await this.saveList(list);
      await SecureStore.deleteItemAsync('fitplan.saved.' + creds.account.id);
      await AsyncStorage.setItem(guestKey, '0');
    }
    clearTimeout(this.timer);
    this.task?.abort();
    await this.writes;
    const stored = await AsyncStorage.getItem(keyFor(creds));
    const workspace = stored ? { ...emptyWorkspace(), ...JSON.parse(stored) as Workspace } : emptyWorkspace();
    await this.vault(creds);
    this.credentials = creds;
    this.refresh = undefined;
    this.render({ loaded: true, account: creds.account, workspace,
      guest: false, adding: false, suggestedEmail: undefined, goToToday, needsLogin: false, sessionReplaced: false, syncing: false, message: undefined });
    this.track('app_open');
    this.schedule();
  }

  async restore() {
    try {
      if (Platform.OS !== 'web') {
        const list = await SecureStore.getItemAsync('fitplan.saved');
        if (list) this.render({ saved: JSON.parse(list) });
        const stored = await SecureStore.getItemAsync(credentialKey);
        if (stored) {
          const creds = JSON.parse(stored) as Credentials;
          if (creds.base.trim().replace(/\/+$/, '') === cloudBase) {
            await this.activate({ ...creds, base: cloudBase });
            return;
          }
          await this.vault();
          this.render({ message: '服务器地址已切换，请重新登录。' });
        }
      }
      const guest = await AsyncStorage.getItem(guestKey);
      this.render({ guest: guest === '1' });
    } catch {
      this.render({ message: '无法读取上次的云同步状态，请重新登录' });
    } finally {
      this.render({ loaded: true });
    }
  }

  async continueAsGuest() {
    await AsyncStorage.setItem(guestKey, '1');
    if (this.view.needsLogin) await this.logout();
    this.render({ guest: true, sessionReplaced: false });
  }

  clearLanding = () => this.render({ goToToday: false });

  async sendEmailCode(email: string, purpose: 'register' | 'login' | 'password-reset') {
    await request(cloudBase, '/auth/' + purpose + '/code', { body: { email: email.trim() } });
  }

  async resetPassword(email: string, code: string, password: string) {
    await request(cloudBase, '/auth/password-reset', {
      body: { email: email.trim(), code, new_password: password },
    });
  }

  async login(email: string, credentials: { password: string; registrationCode?: string } | { code: string }) {
    const base = cloudBase;
    const address = email.trim();
    if ('password' in credentials && credentials.registrationCode !== undefined) {
      await request(base, '/auth/register', { body: { email: address, password: credentials.password, code: credentials.registrationCode } });
    }
    const tokens = 'password' in credentials
      ? await request<Tokens>(base, '/auth/login', { body: { email: address, password: credentials.password } })
      : await request<Tokens>(base, '/auth/login/verify', { body: { email: address, code: credentials.code } });
    const account = await request<Account>(base, '/users/me', { token: tokens.access_token });
    await this.activate({ base, tokens, account }, true);
  }

  async logout() {
    const creds = this.credentials;
    this.task?.abort();
    clearTimeout(this.timer);
    await this.writes;
    if (creds && Platform.OS !== 'web') await this.forget(creds.account);
    await this.vault();
    this.credentials = undefined;
    this.refresh = undefined;
    this.render({ adding: false, suggestedEmail: undefined, account: undefined, workspace: undefined, needsLogin: false, syncing: false, message: undefined });
    if (creds) {
      try {
        await request(creds.base, '/auth/logout', { body: { refresh_token: creds.tokens.refresh_token } });
      } catch (error) {
        if (!(error instanceof ApiError && error.status === 401)) {
          if (!this.credentials) this.render({ message: '已退出本机账号，服务器会话未能确认撤销' });
        }
      }
    }
  }

  private replaced(creds: Credentials, error: unknown) {
    if (this.credentials !== creds || !(error instanceof ApiError) || error.code !== 'session_replaced') return;
    this.task?.abort();
    this.render({ needsLogin: true, sessionReplaced: true, syncing: false, message: error.message });
  }

  private async authorized<T>(creds: Credentials, signal: AbortSignal, path: string, body?: unknown, timeout?: number): Promise<T> {
    const initial = creds.tokens.access_token;
    try {
      return await request<T>(creds.base, path, { token: initial, body, signal, timeout });
    } catch (error) {
      if (error instanceof ApiError && error.code === 'session_replaced') {
        this.replaced(creds, error);
        throw error;
      }
      if (!(error instanceof ApiError && error.status === 401)) throw error;
      if (this.credentials !== creds || signal.aborted) throw error;
      if (creds.tokens.access_token === initial) {
        this.refresh ??= request<Tokens>(creds.base, '/auth/refresh', {
          body: { refresh_token: creds.tokens.refresh_token }, signal,
        }).then(async (tokens) => {
          if (this.credentials === creds && !signal.aborted) {
            await this.vault({ ...creds, tokens });
            creds.tokens = tokens;
          }
          return tokens;
        }).catch(error => {
          this.replaced(creds, error);
          throw error;
        }).finally(() => { if (this.credentials === creds) this.refresh = undefined; });
        await this.refresh;
      }
      return await request<T>(creds.base, path, { token: creds.tokens.access_token, body, signal, timeout }).catch(error => {
        this.replaced(creds, error);
        throw error;
      });
    }
  }

  async reportPresence(base: string, body: { connection_id: string; foreground: boolean }) {
    const creds = this.credentials;
    if (creds && creds.base === base && this.view.needsLogin && body.foreground) return;
    if (creds && creds.base === base && body.foreground) {
      return this.authorized(creds, new AbortController().signal, '/app/presence', body, 4000);
    }
    return request(base, '/app/presence', { body, timeout: 4000 });
  }

  track(name: ProductEvent, subject?: string, category?: Category) {
    const workspace = this.view.workspace;
    if (!this.credentials || !workspace || this.view.needsLogin) return;
    const event = { id: productId(), name, subject, category, app_version: appVersion, occurred_at: new Date().toISOString() };
    void this.persist({ ...workspace, productEvents: [...workspace.productEvents, event].slice(-500) }).catch(() => {});
    if (!this.task && name !== 'sync_failed') this.schedule();
  }

  lookupEnergy = (names: string[]) => {
    const creds = this.credentials;
    const body = { names, app_version: appVersion };
    const signal = new AbortController().signal;
    type EnergyResponse = { coefficients: Record<string, unknown>; unresolved: number; lookup_error?: string };
    if (creds) return this.authorized<EnergyResponse>(creds, signal, '/app/energy/coefficients', body, 45000);
    return request<EnergyResponse>(this.view.base, '/app/energy/catalog', { body, signal, timeout: 12000 });
  };

  contributeEnergy = (matches: Record<string, string>) =>
    request<{ coefficients: Record<string, unknown> }>(this.view.base, '/app/energy/contributions', {
      body: { matches }, timeout: 8000,
    });

  async planningRequest<T>(path: string, body: unknown, timeout = 12000): Promise<T> {
    const creds = this.credentials;
    if (!creds || this.view.needsLogin) throw new Error('请先登录邮箱账号');
    return this.authorized(creds, new AbortController().signal, '/planning/' + path, body, timeout);
  }

  async queueCalendarShare(plan: SharedPlan, placement: SharePlacement, operationId: string, replaceFailed?: string) {
    const current = this.view.workspace;
    if (!this.credentials || !current || this.view.needsLogin) throw new Error('请先登录邮箱账号');
    if (current.calendarShareReceipts?.[operationId] || current.calendarShareQueue?.[operationId]) return;
    const calendarShareQueue = { ...current.calendarShareQueue };
    if (replaceFailed && calendarShareQueue[replaceFailed]?.error) delete calendarShareQueue[replaceFailed];
    calendarShareQueue[operationId] = { plan, placement, operationId };
    await this.persist({ ...current, calendarShareQueue });
    this.schedule();
  }

  async removeFailedCalendarShare(id: string) {
    const current = this.view.workspace;
    if (!current?.calendarShareQueue?.[id]?.error) return;
    const next = { ...current.calendarShareQueue };
    delete next[id];
    await this.persist({ ...current, calendarShareQueue: next });
  }

  async planShareRequest<T>(path: string, body?: unknown, mode: 'public' | 'private' | 'write' = 'private') {
    const route = '/plan-shares/' + path;
    if (mode === 'public') return request<T>(this.view.base, route, { body });
    const creds = this.credentials;
    if (!creds || this.view.needsLogin) throw new Error('请先登录邮箱账号');
    if (mode === 'write') {
      for (let i = 0; this.task && i < 25; i++) await new Promise(resolve => setTimeout(resolve, 200));
      if (this.task) throw new Error('正在同步，请稍后再试');
      await this.synchronize();
      if (this.credentials !== creds) throw new Error('账号已切换，请重新打开分享');
      const workspace = this.view.workspace!;
      if (Object.values(workspace.entries).some(entry => entry.pending || entry.conflict || entry.error)
        || Object.values(workspace.sections).some(section => section.pending || section.conflict)) {
        throw new Error('请先完成云同步并处理冲突');
      }
    }
    const result = await this.authorized<T>(creds, new AbortController().signal, route, body, 45000);
    if (mode === 'write' && this.credentials === creds) await this.synchronize();
    return result;
  }

  async rollingReplan<T>(path: string, body?: unknown) {
    const creds = this.credentials;
    if (!creds || this.view.needsLogin) throw new Error('请先登录邮箱账号');
    if (body !== undefined) {
      for (let i = 0; this.task && i < 25; i++) await new Promise(resolve => setTimeout(resolve, 200));
      if (this.task) throw new Error('正在同步，请稍后再试');
      await this.synchronize();
      if (this.credentials !== creds) throw new Error('账号已切换，请重新打开目标');
      const workspace = this.view.workspace!;
      if (Object.values(workspace.entries).some(e => e.pending || e.conflict || e.error)
        || Object.values(workspace.sections).some(e => e.pending || e.conflict)) {
        throw new Error('请先同步并处理日历冲突，再生成或应用调整');
      }
    }
    const result = await this.authorized<T>(creds, new AbortController().signal, '/planning/replan/' + path, body, 45000);
    if (body !== undefined && path !== 'preview' && !path.endsWith('/compare')) await this.synchronize();
    return result;
  }

  planningInterview(messages: Message[]) {
    return this.planningRequest<{text: string}>('interview', {messages: messages.slice(-16), app_version: appVersion}, 45000);
  }

  async planningComparison(schedule: Schedule, baseline: Slot[]) {
    try {
      return await this.planningRequest<PlanComparison>('compare', { schedule, baseline });
    } catch (error) {
      if (comparisonUnavailable(error)) return { candidates: [], status: 'fallback', elapsed_ms: 0 } satisfies PlanComparison;
      throw error;
    }
  }

  planningSolve(schedule: Schedule) {
    return this.planningRequest<ScheduleResult>('solve', schedule);
  }

  private lastPlanningRequest?: { contents: string; body: object };
  private updatingPlan = false;

  async savePlanning(goals: GuidedGoal[], events: PlanEvent[], options?: {
    schedule?: Schedule; slots?: Slot[]; replacement?: AppData; expected?: string;
    comparisonChoice?: { id: string; token: string };
  }) {
    const creds = this.credentials;
    if (!creds || this.updatingPlan) throw new Error('计划正在保存，请稍候');
    for (let i=0; this.task && i<25; i++) await new Promise(resolve=>setTimeout(resolve,200));
    if (this.task) throw new Error('正在同步，请同步完成后重试');
    const snapshot = this.view.workspace!;
    if (!options?.replacement && (Object.values(snapshot.entries).some(entry=>entry.pending)
      || Object.values(snapshot.sections).some(section=>section.pending))) await this.synchronize();
    if (this.credentials!==creds) throw new Error('账号已切换，请重新打开目标');
    const current = this.view.workspace!;
    if (Object.values(current.entries).some(entry => entry.pending || entry.conflict || entry.error)
        || Object.values(current.sections).some(section => section.pending || section.conflict)) {
      this.schedule();
      throw new Error('请先同步并处理待上传更改，再保存目标');
    }
    const updated = replaceEvents(current, events, mutationId);
    const mutations = Object.values(updated.entries).flatMap(entry => entry.pending ? [entry.pending] : []);
    if (options?.replacement) {
      // Confirm every retained key as well as every replaced key for the workspace operation.
      for (const [key, entry] of Object.entries(updated.entries)) {
        if (!entry.pending && entry.remote?.event) mutations.push({ key, expectedVersion: entry.remote.version,
          mutationId: mutationId(), event: entry.remote.event });
      }
    }
    const replacement = options?.replacement;
    const revisions = Object.fromEntries(Object.entries(current.sections).map(([kind, section]) => [kind, section.revision]));
    if (options?.expected && options.expected !== this.planningStamp()) throw new Error('账号数据已变化，请重新预览');
    const self = {
      cursor: current.cursor, revision: current.sections.planning?.revision ?? 0, goals,
      events: mutations.map(({mutationId: _id,...mutation}) => mutation), schedule: options?.schedule, slots: options?.slots,
      ...(options?.comparisonChoice ? { comparison_choice: options.comparisonChoice } : {}),
      ...(replacement ? { sections: { templates: replacement.templates, library: replacement.library,
        settings: cloudSettings(replacement.settings), suggestions: replacement.suggestions, chat: replacement.chat,
        localReplans: replacement.localReplans ?? [] }, revisions } : {}),
    };
    const contents = canonical(self);
    if (this.lastPlanningRequest?.contents !== contents) this.lastPlanningRequest = {
      contents, body: { ...self, events: mutations, id: productId() },
    };
    clearTimeout(this.timer);
    this.updatingPlan = true;
    try {
      await this.planningRequest('apply', this.lastPlanningRequest.body, 45000);
      this.lastPlanningRequest = undefined;
    } finally {
      this.updatingPlan = false;
      if (this.credentials === creds) await this.synchronize();
    }
  }

  async replaceWorkspace(replacement: AppData, expected?: string) {
    const ids = new Map(replacement.planning.flatMap(goal => goal.tasks.map(task => [task.id, productId()] as const)));
    const goalIds = new Map(replacement.planning.map(goal => [goal.id, productId()]));
    const revisions = replacement.localReplans ?? [];
    for (const revision of revisions) {
      for (const goal of [revision.original, revision.updated]) {
        for (const task of goal?.tasks ?? []) if (!ids.has(task.id)) ids.set(task.id, productId());
      }
    }
    const remap = (goal: GuidedGoal) => ({
      ...goal, id: goalIds.get(goal.id) ?? goal.id, eventIds: goal.eventIds.map(id => ids.get(id) ?? id),
      tasks: goal.tasks.map(task => ({
        ...task, id: ids.get(task.id)!, prerequisites: task.prerequisites.map(id => ids.get(id) ?? id),
        replacementFor: task.replacementFor ? ids.get(task.replacementFor) ?? task.replacementFor : undefined,
      })),
    });
    const goals = replacement.planning.map(remap);
    const eventId = (id: string) => ids.get(id) ?? id;
    const remapEvents = (snapshots: typeof revisions[number]['before']) => snapshots && Object.fromEntries(
      Object.entries(snapshots).map(([key, event]) => [eventId(key), event ? { ...event, id: eventId(event.id) } : null]));
    const localReplans = revisions.filter(row => goalIds.has(row.goalId)).map(row => ({
      ...row, goalId: goalIds.get(row.goalId)!, original: remap(row.original), updated: row.updated && remap(row.updated),
      before: remapEvents(row.before), after: remapEvents(row.after),
      frozen: row.frozen.map(item => ({ ...item, id: eventId(item.id) })),
      changes: row.changes.map(item => ({ ...item, id: eventId(item.id) })),
    }));
    const events = replacement.events.map(event => ({ ...event, id: ids.get(event.id) ?? event.id }));
    const suggestions = replacement.suggestions.map(suggestion => ({
      ...suggestion, ops: suggestion.ops?.map(op => 'eventId' in op ? { ...op, eventId: ids.get(op.eventId) ?? op.eventId } : op),
      appliedEventIds: suggestion.appliedEventIds?.map(id => ids.get(id) ?? id),
    }));
    const chat = replacement.chat.map(message => ({
      ...message, ops: message.ops?.map(op => 'eventId' in op ? { ...op, eventId: ids.get(op.eventId) ?? op.eventId } : op),
    }));
    await this.savePlanning(goals, events, { replacement: { ...replacement, suggestions, chat, localReplans }, expected });
  }

  planningStamp() {
    const workspace = this.view.workspace;
    return canonical([workspace?.cursor ?? 0, Object.entries(workspace?.sections ?? {})
      .map(([kind, section]) => [kind, section.revision])]);
  }

  async displayProfile(body?: { nickname: string; avatar: string | null }) {
    const creds = this.credentials;
    if (!creds || this.view.needsLogin) throw new Error('请先登录邮箱账号');
    return this.authorized<{ nickname: string | null; avatar: string | null }>(creds, new AbortController().signal,
      '/users/me/display-profile', body);
  }

  async challenges<T>(suffix = '', body?: unknown): Promise<T> {
    const creds = this.credentials;
    if (!creds || this.view.needsLogin) throw new Error('请先登录邮箱账号');
    return this.authorized<T>(creds, new AbortController().signal, '/challenges' + suffix, body);
  }

  async goals<T>(suffix = '', body?: unknown): Promise<T> {
    const creds = this.credentials;
    if (!creds) throw new Error('请先登录邮箱账号');
    return this.authorized<T>(creds, new AbortController().signal, '/goals' + suffix, body);
  }

  async sendFeedback(category: 'problem' | 'suggestion' | 'other', body: string) {
    const creds = this.credentials;
    if (!creds || this.view.needsLogin) throw new Error('请先登录邮箱账号');
    await this.authorized(creds, new AbortController().signal, '/app/feedback', {
      category, body, app_version: appVersion,
    });
  }

  aiConfig(settings: AISettings): AISettings {
    const creds = this.credentials;
    if (!creds) return settings;
    return {
      ...settings,
      managedRequest: async (payload) => {
        if (this.credentials !== creds) throw new Error('账号已切换');
        return this.authorized(creds, new AbortController().signal, '/app/ai',
          { ...payload, app_version: appVersion }, 45000);
      },
    };
  }

  edit(previous: AppData, next: AppData) {
    const current = this.view.workspace;
    if (!current) return;
    const workspace = next.events === previous.events ? current : replaceEvents(current, next.events, mutationId);
    const sections = { ...workspace.sections };
    for (const kind of sectionNames) {
      if (previous[kind] === next[kind]) continue;
      const saved = sections[kind];
      const value = kind === 'settings' ? cloudSettings(next.settings) : next[kind];
      sections[kind] = { revision: saved?.revision ?? 0, value, pending: true, conflict: saved?.conflict };
    }
    void this.persist({ ...workspace, sections }).catch(() => {});
    this.schedule();
  }

  resolveSection(kind: SectionKind, useLocal: boolean) {
    const current = this.view.workspace;
    const section = current?.sections[kind];
    if (!current || !section?.conflict) return;
    const remote = section.conflict;
    const value = useLocal ? section.value : remote.payload;
    void this.persist({ ...current, sections: {
      ...current.sections, [kind]: { revision: remote.revision, value, pending: useLocal },
    } }).catch(() => {});
    this.schedule();
  }

  private async synchronizeSections(creds: Credentials, signal: AbortSignal) {
    const remotes = await this.authorized<Partial<Record<SectionKind, ServerSection>>>(creds, signal, '/sync/workspace');
    for (const kind of sectionNames) {
      if (signal.aborted || this.credentials !== creds) return;
      const current = this.view.workspace!;
      const local = current.sections[kind];
      const remote = remotes[kind];
      if (local?.conflict) continue;
      if (local?.pending) {
        const reply = await this.authorized<ServerSection & { outcome: string }>(
          creds, signal, '/sync/workspace/' + kind,
          { expected_revision: local.revision, payload: local.value },
        );
        if (signal.aborted || this.credentials !== creds) return;
        const latest = this.view.workspace!;
        const currentValue = latest.sections[kind]?.value ?? local.value;
        const same = canonical(reply.payload) === canonical(local.value);
        const conflict = reply.outcome === 'conflict' && !same ? reply : undefined;
        await this.persist({ ...latest, sections: { ...latest.sections, [kind]: {
          revision: reply.revision, value: currentValue, pending: Boolean(conflict) || currentValue !== local.value, conflict,
        } } });
      } else if (remote && remote.revision !== local?.revision) {
        await this.persist({ ...current, sections: { ...current.sections, [kind]: {
          revision: remote.revision, value: remote.payload,
        } } });
      } else if (!local && !remote && (kind === 'suggestions' || kind === 'chat') && current[kind].length) {
        await this.persist({ ...current, sections: { ...current.sections, [kind]: {
          revision: 0, value: current[kind], pending: true,
        } } });
        this.schedule();
      }
    }
  }

  async importLegacy(events: PlanEvent[]) {
    const current = this.view.workspace;
    if (!current) throw new Error('请先登录');
    // Persist the pre-import copy separately before any upload becomes eligible.
    await this.persist({ ...current, importBackup: events });
    if (this.view.workspace?.importBackup !== events) return;
    await this.persist(importEvents(this.view.workspace, events, mutationId));
    this.schedule();
  }

  resolve(key: string, keepLocal: boolean) {
    if (!this.view.workspace) return;
    void this.persist(resolveEntry(this.view.workspace, key, keepLocal, mutationId)).catch(() => {});
    this.schedule();
  }

  schedule() {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.synchronize(), 450);
  }

  private async transmitProductEvents(creds: Credentials, signal: AbortSignal) {
    while (this.credentials === creds && !signal.aborted) {
      const batch = this.view.workspace!.productEvents.slice(0, 50);
      if (!batch.length) break;
      await this.authorized(creds, signal, '/app/events/batch', batch);
      if (this.credentials !== creds || signal.aborted) return;
      const current = this.view.workspace!;
      const acknowledged = new Set(batch.map(event => event.id));
      await this.persist({ ...current, productEvents: current.productEvents.filter(event => !acknowledged.has(event.id)) });
    }
  }

  async synchronize() {
    if (this.updatingPlan) return;
    const creds = this.credentials;
    if (!creds || this.view.needsLogin || (this.task && !this.task.signal.aborted)) return;
    const task = new AbortController();
    this.task = task;
    const active = () => this.credentials === creds && !task.signal.aborted;
    this.render({ syncing: true, message: undefined });
    try {
      await this.writes;
      let uploaded = false;
      while (active()) {
        const pending = Object.values(this.view.workspace!.entries).find((entry) => entry.pending && !entry.error)?.pending;
        if (!pending) break;
        try {
          const reply = await this.authorized<{ outcome: 'applied' | 'conflict'; record: RemoteRecord | null }>(
            creds, task.signal, '/sync/mutations', pending
          );
          if (reply.outcome === 'applied') uploaded = true;
          if (active() && reply.outcome === 'conflict') this.track('sync_conflict');
          if (active()) await this.persist(acknowledge(
            this.view.workspace!, pending, reply.record, reply.outcome === 'conflict', mutationId
          ));
        } catch (error) {
          if (!active()) return;
          if (!(error instanceof ApiError && (error.status === 422 || error.status === 409))) throw error;
          const ws = this.view.workspace!;
          const entry = ws.entries[pending.key];
          await this.persist({ ...ws, entries: { ...ws.entries,
            [pending.key]: { ...entry, error: '服务器未接受这条记录，请修改后重试' } } });
        }
      }
      if (active()) {
        const working = this.view.workspace!;
        const blocked = Object.values(working.entries).some(entry => entry.pending || entry.error || entry.conflict);
        if (!blocked) {
          for (const [id, job] of Object.entries(working.calendarShareQueue ?? {})) {
            if (!active() || job.error) continue;
            try {
              const receipt = await this.authorized<ShareCopyResult>(creds, task.signal, '/plan-shares/calendar-copy',
                { plan: job.plan, ...job.placement, operation_id: job.operationId }, 12000);
              if (!active()) return;
              const current = this.view.workspace!;
              const queue = { ...current.calendarShareQueue };
              delete queue[id];
              await this.persist({ ...current, calendarShareQueue: queue,
                calendarShareReceipts: { ...current.calendarShareReceipts, [id]: receipt } });
              uploaded = true;
            } catch (error) {
              if (!active()) return;
              if (!(error instanceof ApiError && [400, 409, 422].includes(error.status))) throw error;
              const current = this.view.workspace!;
              await this.persist({ ...current, calendarShareQueue: {
                ...current.calendarShareQueue, [id]: { ...job, error: error.message },
              } });
            }
          }
        }
      }
      while (active()) {
        const cursor = this.view.workspace!.cursor;
        const page = await this.authorized<{ records: RemoteRecord[]; cursor: number; hasMore: boolean }>(
          creds, task.signal, '/sync/changes?cursor=' + cursor
        );
        if (!active()) return;
        const current = this.view.workspace!;
        if (page.records.length || page.cursor !== cursor) await this.persist(mergePage(current, page.records, page.cursor));
        if (!page.hasMore) break;
      }
      if (active()) await this.synchronizeSections(creds, task.signal);
      if (active() && uploaded) this.track('sync_ok');
      if (active()) await this.transmitProductEvents(creds, task.signal);
      if (active()) this.render({ message: '已完成本次同步' });
    } catch (error) {
      if (active()) {
        this.track('sync_failed');
        this.render({ needsLogin: error instanceof ApiError && error.status === 401, message: describe(error) });
      }
    } finally {
      if (this.task === task) {
        this.task = undefined;
        if (active()) this.render({ syncing: false });
      }
    }
  }
}
