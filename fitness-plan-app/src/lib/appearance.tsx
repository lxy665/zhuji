import AsyncStorage from '@react-native-async-storage/async-storage';
import { Directory, File, Paths } from 'expo-file-system';
import { launchImageLibraryAsync, type ImagePickerAsset } from 'expo-image-picker';
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Platform, useColorScheme, type ImageSourcePropType } from 'react-native';

const key = 'fitplan.appearance.v1';
import { readColorTone, type ColorTone } from './colorTones';
import { toneImages } from './toneImages';

const defaultImage = toneImages.blue;

export type ThemeMode = 'system' | 'light' | 'dark';
type Scheme = Exclude<ThemeMode, 'system'>;
type LocalPhoto = { id: string; name: string; filename?: string; data?: string };
type Preferences = { theme: ThemeMode; tone: ColorTone; backgrounds: Record<string, string | undefined>; photos: LocalPhoto[] };
const defaults: Preferences = { theme: 'system', tone: 'blue', backgrounds: {}, photos: [] };

function storageDirectory() {
  return new Directory(Paths.document, 'appearance-backgrounds');
}

function photoSource(photo: LocalPhoto): ImageSourcePropType {
  if (Platform.OS === 'web') return { uri: photo.data };
  return photo.filename ? { uri: new File(storageDirectory(), photo.filename).uri } : defaultImage;
}

function readPreferences(raw: string | null): Preferences {
  if (!raw) return defaults;
  const parsed = JSON.parse(raw) as Partial<Preferences>;
  const theme = parsed.theme === 'light' || parsed.theme === 'dark' ? parsed.theme : 'system';
  const photos = Array.isArray(parsed.photos) ? parsed.photos.filter(photo => {
    if (typeof photo?.id !== 'string' || typeof photo.name !== 'string') return false;
    if (Platform.OS === 'web') return typeof photo.data === 'string' && photo.data.startsWith('data:image/');
    return !!photo.filename && /^[a-z0-9-]+\.[a-z0-9]{2,5}$/.test(photo.filename) && new File(storageDirectory(), photo.filename).exists;
  }) : [];
  const backgrounds: Preferences['backgrounds'] = {};
  for (const [stored, id] of Object.entries(parsed.backgrounds ?? {})) {
    if (!photos.some(photo => photo.id === id)) continue;
    const scope = stored === 'light' || stored === 'dark' ? 'blue:' + stored : stored;
    const [tone, scheme] = scope.split(':');
    if (readColorTone(tone) === tone && (scheme === 'light' || scheme === 'dark')) backgrounds[scope] = id;
  }
  return { theme, tone: readColorTone(parsed.tone), backgrounds, photos };
}

async function storePhoto(asset: ImagePickerAsset): Promise<LocalPhoto> {
  const id = Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10);
  const name = asset.fileName?.replace(/\.[^.]+$/, '').slice(0, 45) || '相册照片';
  if (Platform.OS === 'web') {
    const data = asset.base64 ? 'data:image/jpeg;base64,' + asset.base64 : asset.uri;
    if (!data.startsWith('data:image/')) throw new Error('无法读取这张照片，请试试其他图片');
    return { id, name, data };
  }
  const extension = (asset.fileName ?? asset.uri).match(/\.([a-z0-9]{2,5})(?:\?|$)/i)?.[1]?.toLowerCase() ?? 'jpg';
  const directory = storageDirectory();
  directory.create({ idempotent: true, intermediates: true });
  const filename = id + '.' + extension;
  const target = new File(directory, filename);
  await new File(asset.uri).copy(target);
  return { id, name, filename };
}

type Appearance = {
  theme: ThemeMode; scheme: Scheme; tone: ColorTone;
  background: ImageSourcePropType; defaultBackground: ImageSourcePropType;
  currentId?: string; photos: { id: string; name: string; source: ImageSourcePropType }[];
  setTheme: (theme: ThemeMode) => Promise<void>;
  setTone: (tone: ColorTone) => Promise<void>;
  selectBackground: (id?: string) => Promise<void>;
  addPhoto: () => Promise<void>;
};
const AppearanceContext = createContext<Appearance | undefined>(undefined);

export function AppAppearanceProvider({ children, synced, onAppearanceChange }: {
  children: ReactNode;
  synced?: Pick<Preferences, 'theme' | 'tone'>;
  onAppearanceChange?: (appearance: Pick<Preferences, 'theme' | 'tone'>) => void;
}) {
  const system = useColorScheme() === 'dark' ? 'dark' : 'light';
  const [preferences, setPreferences] = useState(defaults);
  const current = useRef(defaults);
  const storage = useRef(Promise.resolve());
  useEffect(() => {
    let mounted = true;
    void AsyncStorage.getItem(key).then(saved => {
      if (!mounted) return;
      const next = readPreferences(saved);
      current.current = next;
      setPreferences(next);
    }).catch(() => {});
    return () => { mounted = false; };
  }, []);

  const remember = useCallback((update: (previous: Preferences) => Preferences) => {
    const write = storage.current.then(async () => {
      const next = update(current.current);
      await AsyncStorage.setItem(key, JSON.stringify(next));
      current.current = next;
      setPreferences(next);
    });
    storage.current = write.catch(() => {});
    return write;
  }, []);
  const theme = synced?.theme ?? preferences.theme;
  const tone = synced?.tone ? readColorTone(synced.tone) : preferences.tone;
  const scheme = theme === 'system' ? system : theme;
  const setTheme = useCallback(async (next: ThemeMode) => {
    if (onAppearanceChange) onAppearanceChange({ theme: next, tone });
    else await remember(previous => ({ ...previous, theme: next }));
  }, [onAppearanceChange, remember, tone]);
  const setTone = useCallback(async (next: ColorTone) => {
    if (onAppearanceChange) onAppearanceChange({ theme, tone: next });
    else await remember(previous => ({ ...previous, tone: next }));
  }, [onAppearanceChange, remember, theme]);
  const scope = tone + ':' + scheme;
  const selectBackground = useCallback((id?: string) => remember(previous => ({
    ...previous, backgrounds: { ...previous.backgrounds, [scope]: id },
  })), [remember, scope]);

  const addPhoto = useCallback(async () => {
    const picked = await launchImageLibraryAsync({
      mediaTypes: ['images'], allowsEditing: false, quality: .82, base64: Platform.OS === 'web',
    });
    if (picked.canceled || !picked.assets[0]) return;
    const photo = await storePhoto(picked.assets[0]);
    try {
      await remember(previous => ({ ...previous, photos: [...previous.photos, photo],
        backgrounds: { ...previous.backgrounds, [scope]: photo.id } }));
    } catch (error) {
      if (Platform.OS !== 'web' && photo.filename) {
        const file = new File(storageDirectory(), photo.filename);
        if (file.exists) file.delete();
      }
      throw error;
    }
  }, [remember, scope]);
  const value = useMemo(() => {
    const currentId = preferences.backgrounds[scope];
    const defaultBackground = toneImages[tone];
    const photos = preferences.photos.map(photo => ({ id: photo.id, name: photo.name, source: photoSource(photo) }));
    return { theme, scheme, tone, currentId, photos,
      background: photos.find(photo => photo.id === currentId)?.source ?? defaultBackground,
      defaultBackground, setTheme, setTone, selectBackground, addPhoto };
  }, [preferences, scheme, scope, setTheme, setTone, selectBackground, addPhoto, theme, tone]);
  return <AppearanceContext.Provider value={value}>{children}</AppearanceContext.Provider>;
}

export function useAppAppearance() {
  const appearance = useContext(AppearanceContext);
  if (!appearance) throw new Error('个性化设置尚未加载');
  return appearance;
}

export function useAppColorTone(): ColorTone {
  return useContext(AppearanceContext)?.tone ?? 'blue';
}

export function useAppColorScheme(): Scheme {
  const appearance = useContext(AppearanceContext);
  const system = useColorScheme();
  return appearance?.scheme ?? (system === 'dark' ? 'dark' : 'light');
}
