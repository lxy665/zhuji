import type { ImageSourcePropType } from 'react-native';
import type { ColorTone } from './colorTones';

export const toneImages: Record<ColorTone, ImageSourcePropType> = {
  blue: require('../../assets/images/themes/blue.webp'),
  red: require('../../assets/images/themes/red.webp'),
  yellow: require('../../assets/images/themes/yellow.webp'),
  green: require('../../assets/images/themes/green.webp'),
  pink: require('../../assets/images/themes/pink.webp'),
  purple: require('../../assets/images/themes/purple.webp'),
  prism: require('../../assets/images/themes/prism.webp'),
  cyber: require('../../assets/images/themes/cyber.webp'),
  tech: require('../../assets/images/themes/tech.webp'),
};
