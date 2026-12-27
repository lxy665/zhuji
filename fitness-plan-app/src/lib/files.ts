import * as DocumentPicker from 'expo-document-picker';
import { File, Paths } from 'expo-file-system';
import * as Sharing from 'expo-sharing';
import { Platform } from 'react-native';

export interface PickedFile {
  name: string;
  text: string;
}

export async function pickTextFile(maxBytes?: number): Promise<PickedFile | null> {
  const res = await DocumentPicker.getDocumentAsync({
    type: ['application/json', 'text/plain', 'application/octet-stream', '*/*'],
    copyToCacheDirectory: true,
    multiple: false,
  });
  if (res.canceled || !res.assets?.length) return null;
  const asset = res.assets[0];
  if (maxBytes !== undefined && asset.size !== undefined && asset.size > maxBytes) throw new Error('分享文件过大');
  if (Platform.OS === 'web') {
    const webAsset = asset as unknown as { file?: { text: () => Promise<string> } };
    if (webAsset.file?.text) {
      return { name: asset.name ?? 'plan.fitplan', text: await webAsset.file.text() };
    }
    const resp = await fetch(asset.uri);
    return { name: asset.name ?? 'plan.fitplan', text: await resp.text() };
  }
  const file = new File(asset.uri);
  return { name: asset.name ?? 'plan.fitplan', text: await file.text() };
}

export async function shareTextFile(
  filename: string,
  text: string,
  mimeType = 'application/json'
): Promise<'shared' | 'downloaded'> {
  if (Platform.OS === 'web') {
    const blob = new Blob([text], { type: mimeType });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.rel = 'noopener';
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
    return 'downloaded';
  }
  const file = new File(Paths.cache, filename);
  if (file.exists) file.delete();
  file.create();
  await file.write(text);
  if (await Sharing.isAvailableAsync()) {
    await Sharing.shareAsync(file.uri, { mimeType, dialogTitle: filename });
    return 'shared';
  }
  return 'downloaded';
}