/**
 * Vue 绑定层：只做“把 headless controller 接到响应式系统”。
 * 任何会话逻辑都不在这里复制，全部来自 @exoskeleton/ui-core。
 */
import {
  type AguiAgent,
  createExoChat,
  type ExoChatController,
  type ExoChatOptions,
  type ExoChatState,
  type Locale,
} from "@exoskeleton/ui-core";
import { getCurrentScope, onScopeDispose, type ShallowRef, shallowRef } from "vue";

export interface UseExoChatOptions extends Omit<ExoChatOptions, "agent"> {
  /** 生产用 createHttpAgent；测试可注入假 agent。 */
  agent: AguiAgent;
}

export interface UseExoChatReturn {
  state: ShallowRef<ExoChatState>;
  send: (text: string) => Promise<void>;
  abort: () => void;
  approve: (interruptId: string) => Promise<void>;
  reject: (interruptId: string) => Promise<void>;
  retry: () => Promise<void>;
  newThread: () => void;
  setLocale: (locale: Locale) => void;
  setAutoApprove: (enabled: boolean) => void;
  /** 逃生口：需要读非响应式方法时用。 */
  chat: ExoChatController;
}

export function useExoChat(options: UseExoChatOptions): UseExoChatReturn {
  const chat = createExoChat(options);
  const state = shallowRef(chat.getState());
  const unsubscribe = chat.subscribe((next) => {
    state.value = next;
  });

  if (getCurrentScope()) {
    onScopeDispose(() => {
      unsubscribe();
      chat.destroy();
    });
  }

  return {
    state,
    send: (text) => chat.send(text),
    abort: () => chat.abort(),
    approve: (interruptId) => chat.approve(interruptId),
    reject: (interruptId) => chat.reject(interruptId),
    retry: () => chat.retry(),
    newThread: () => chat.newThread(),
    setLocale: (locale) => chat.setLocale(locale),
    setAutoApprove: (enabled) => chat.setAutoApprove(enabled),
    chat,
  };
}
