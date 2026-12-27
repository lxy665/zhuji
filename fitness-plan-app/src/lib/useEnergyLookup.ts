import AsyncStorage from '@react-native-async-storage/async-storage';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AppState } from 'react-native';

import { lookupEnergyCodes } from './ai';
import { asEnergyCoefficient, energyCoefficientFor, hasCompletedEnergy, movementsForLookup, needsEnergyCalibration, type EnergyCoefficient, type EnergyCodes } from './trainingEnergy';
import type { AISettings, PlanEvent } from './types';

const KEY = 'fitplan.energy-lookup.v3';
const LOOKUP_INTERVAL = 14 * 86_400_000;
type Stored = { lastAttempt: number; coefficients: Record<string, EnergyCoefficient>; pending?: Record<string, string> };
type SharedLookup = (names: string[]) => Promise<{
  coefficients: Record<string, unknown>;
}>;
export type EnergyRefreshResult = 'loading' | 'busy' | 'no-records' | 'current' | { updated: number };

const empty: Stored = { lastAttempt: 0, coefficients: {} };

export function useEnergyLookup(events: PlanEvent[], getAI: () => AISettings, shared: SharedLookup, scope: string, account: boolean, contribute: (matches: Record<string, string>) => ReturnType<SharedLookup>, onCalibrate: (codes: EnergyCodes, source: PlanEvent[], scope: string) => number) {
  const pendingEvents = useMemo(() => events.filter(needsEnergyCalibration), [events]);
  const names = useMemo(() => movementsForLookup(pendingEvents, true), [pendingEvents]);
  const storageKey = KEY + '.' + (scope || 'guest');
  const activeKey = useRef(storageKey);
  activeKey.current = storageKey;
  const [saved, setSaved] = useState<{ key: string; value: Stored }>();
  const cache = saved?.key === storageKey ? saved.value : undefined;
  const [busy, setBusy] = useState(false);
  const checking = useRef(false);
  useEffect(() => {
    let mounted = true;
    const load = async () => {
      const text = await AsyncStorage.getItem(storageKey);
      if (text) return JSON.parse(text) as Stored;
      if (!account) return empty;
      const legacy = await AsyncStorage.getItem(KEY + '.shared');
      const parsed = legacy ? JSON.parse(legacy) as Stored : empty;
      return { lastAttempt: 0, coefficients: parsed?.coefficients ?? {} };
    };
    void load().then((saved) => {
      if (mounted) setSaved({ key: storageKey, value: saved?.coefficients ? saved : empty });
    }).catch(() => { if (mounted) setSaved({ key: storageKey, value: empty }); });
    return () => { mounted = false; };
  }, [account, storageKey]);

  const refresh = useCallback(async (manual = false): Promise<EnergyRefreshResult> => {
    if (!cache) return 'loading';
    if (checking.current) return 'busy';
    if (!pendingEvents.length) return events.some(hasCompletedEnergy) ? 'current' : 'no-records';
    const now = Date.now();
    if (!manual && now - cache.lastAttempt < LOOKUP_INTERVAL) return 'current';
    checking.current = true;
    setBusy(true);
    const attempted = { ...cache, lastAttempt: now };
    try {
      // Save the attempt before requesting so a restart cannot run it repeatedly.
      await AsyncStorage.setItem(storageKey, JSON.stringify(attempted)).catch(() => undefined);
      const coefficients = { ...cache.coefficients };
      const ordered = [...names].sort((left, right) => Number(Boolean(coefficients[left])) - Number(Boolean(coefficients[right])));
      // A single refresh asks the backend about a bounded batch; unresolved names can be retried later.
      const batch = ordered.slice(0, 100);
      let missing = batch;
      const pending = { ...cache.pending };
      try {
        const reply = batch.length ? await shared(batch) : { coefficients: {} };
        missing = batch.filter((name) => {
          const value = asEnergyCoefficient(reply.coefficients[name]);
          if (value) { coefficients[name] = value; delete pending[name]; }
          return !value;
        });
      } catch {
        // Keep cached coefficients when the shared catalog is offline.
      }

      if (!account && missing.length) {
        const ai = getAI();
        const candidates = missing.filter((name) => !coefficients[name]).slice(0, 8);
        if (ai.apiKey.trim() && candidates.length) {
          try {
            const result = await lookupEnergyCodes(ai, candidates);
            for (const name of candidates) {
              const code = result[name];
              if (code) {
                coefficients[name] = energyCoefficientFor(code);
                pending[name] = code;
              }
            }
          } catch {
            // The remaining movements use local estimates.
          }
        }
      }

      if (!account) {
        const sending = Object.fromEntries(Object.entries(pending).slice(0, 8));
        if (Object.keys(sending).length) {
          try {
            const reply = await contribute(sending);
            for (const name of Object.keys(sending)) {
              const verified = asEnergyCoefficient(reply.coefficients[name]);
              if (verified) { coefficients[name] = verified; delete pending[name]; }
            }
          } catch {
            // Retry unresolved contributions during a later calibration.
          }
        }
      }
      const updated = { ...attempted, coefficients, pending };
      await AsyncStorage.setItem(storageKey, JSON.stringify(updated)).catch(() => undefined);
      if (activeKey.current !== storageKey) return 'loading';
      const count = onCalibrate(coefficients, pendingEvents, scope);
      setSaved((current) => current?.key === storageKey ? { key: storageKey, value: updated } : current);
      return { updated: count };
    } finally {
      checking.current = false;
      setBusy(false);
    }
  }, [account, cache, contribute, events, getAI, names, onCalibrate, pendingEvents, scope, shared, storageKey]);

  useEffect(() => {
    function check() {
      if (AppState.currentState !== 'background' && AppState.currentState !== 'inactive') void refresh();
    }
    check();
    const listener = AppState.addEventListener('change', (state) => { if (state === 'active') check(); });
    const interval = setInterval(check, 60 * 60 * 1000);
    return () => { listener.remove(); clearInterval(interval); };
  }, [refresh]);

  const codes = useMemo<EnergyCodes>(() => {
    const values: Record<string, EnergyCoefficient> = {};
    for (const [name, entry] of Object.entries(cache?.coefficients ?? {})) {
      const verified = asEnergyCoefficient(entry);
      if (verified) values[name] = verified;
    }
    return values;
  }, [cache]);
  return { codes, busy, refresh };
}
