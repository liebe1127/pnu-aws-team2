'use client';
// 3D 장면 색을 지금 테마(다크/라이트)에 맞춰 준다. 테마가 바뀌면 다시 그린다.
import { useTheme } from '@/components/ThemeToggle';
import { SCENE, type Mode, type ScenePalette } from './tokens';

export function useScene(): ScenePalette & { mode: Mode } {
  const mode = useTheme();
  return { ...SCENE[mode], mode };
}
