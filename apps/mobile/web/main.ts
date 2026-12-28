import { createSSRApp } from 'vue';
import App from './App.uvue';
import { installViewerRestrictions } from './web/player-guard';

installViewerRestrictions(window);

export function createApp() {
  return { app: createSSRApp(App) };
}
