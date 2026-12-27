import { useFocusEffect } from 'expo-router';
import { useCallback } from 'react';

import { useCloud } from './cloudProvider';
import type { ProductEvent } from './cloudController';

export function useProductScreen(name: ProductEvent) {
  const { controller } = useCloud();
  useFocusEffect(useCallback(() => { controller.track(name); }, [controller, name]));
}

