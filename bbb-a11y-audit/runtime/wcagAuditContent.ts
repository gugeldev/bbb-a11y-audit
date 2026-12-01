import { BrowserContext } from '@playwright/test';

import { joinMutedMicrophone } from '../audio/util';
import { ELEMENT_WAIT_LONGER_TIME } from '../core/constants';
import { elements as e } from '../core/elements';
import { Page } from '../core/page';
import { MultiUsers } from '../user/multiusers';
import { AuditRecorder, errorMessage, pressEscape } from './wcagAuditRecorder';

/**
 * "Sala cheia": puts a meeting in the content states that reveal low-vision problems before its
 * screens are audited: every kind of chat message (plain, with a link, edited, deleted, a reply, from
 * someone who left), someone talking (the suite's fake microphone plays speech), a raised hand, a
 * reaction, the moderator talking while muted (muted alert) and a persistent toast (the recording
 * confirmation, in meetings created with record=true).
 *
 * The steps are data: `CONTENT_STEPS` lists them in order and `prepareContent` runs the ones asked
 * for, recording each as `{ id, ok, note }` in the scenario's `checks.content`. A step that cannot
 * run here (no recording, no speech detected) is recorded as not possible, never as a failure of the
 * client, and the states that depend on it say so.
 */

export interface RoomActors {
  users: MultiUsers;
  context: BrowserContext;
  mod: Page;
  att: Page;
}

export interface ContentStep {
  id: string;
  /** What the step leaves on screen, in the report language. */
  description: string;
  run: (actors: RoomActors) => Promise<string | void>;
}

export const CHAT_TEXT = {
  plain: 'Mensagem simples da auditoria',
  link: 'Mensagem com um link https://www.bigbluebutton.org no meio da frase',
  edited: 'Mensagem editada pela auditoria',
  deleted: 'Mensagem que vai ser apagada',
  reply: 'Resposta a uma mensagem',
  left: 'Mensagem de quem saiu da sala',
};

async function openChat(user: Page) {
  const { page } = user;
  if (
    await page
      .locator(e.hidePublicChat)
      .isVisible()
      .catch(() => false)
  )
    return;
  await page.locator(e.messagesSidebarButton).first().click();
  await page.waitForTimeout(800);
  const chatButton = page.locator(e.chatButton).first();
  if (!(await page.locator(e.hidePublicChat).isVisible()) && (await chatButton.isVisible())) await chatButton.click();
  await user.hasElement(e.hidePublicChat, 'should display the public chat');
}

async function send(user: Page, text: string) {
  await openChat(user);
  await user.page.locator(e.chatBox).fill(text);
  await user.waitAndClick(e.sendButton);
  await user.page
    .locator(e.chatMessageItem)
    .filter({ hasText: text.slice(0, 20) })
    .last()
    .waitFor({ timeout: ELEMENT_WAIT_LONGER_TIME });
}

/** Hovers the last message with `text` and clicks one of its toolbar buttons. */
async function messageAction(user: Page, text: string, button: string) {
  const message = user.page.locator(e.chatMessageItem).filter({ hasText: text }).last();
  await message.hover();
  await message.locator(e.messageToolbar).waitFor({ state: 'visible' });
  await message.locator(button).click();
}

export const CONTENT_STEPS: ContentStep[] = [
  {
    id: 'chat-plain',
    description: 'mensagem simples do moderador no chat público',
    run: ({ mod }) => send(mod, CHAT_TEXT.plain),
  },
  {
    id: 'chat-link',
    description: 'mensagem do participante com um link no meio do texto',
    run: ({ att }) => send(att, CHAT_TEXT.link),
  },
  {
    id: 'chat-reply',
    description: 'resposta do moderador citando a mensagem com link',
    run: async ({ mod }) => {
      await messageAction(mod, 'link', e.replyMessageButton);
      await send(mod, CHAT_TEXT.reply);
    },
  },
  {
    id: 'chat-edited',
    description: 'mensagem editada (rótulo "Edited")',
    run: async ({ mod }) => {
      await send(mod, 'Mensagem que vai ser editada');
      await messageAction(mod, 'vai ser editada', e.editMessageButton);
      await mod.page.locator(e.chatBox).fill(CHAT_TEXT.edited);
      await mod.waitAndClick(e.sendButton);
      // 4.0 and 4.1 mark it differently: the label (4.1) or the text "Edited" (4.0).
      await mod.page
        .locator(`${e.chatMessageEditedLabel}, ${e.chatMessageItem}:has-text("Edited")`)
        .first()
        .waitFor({ timeout: ELEMENT_WAIT_LONGER_TIME });
    },
  },
  {
    id: 'chat-deleted',
    description: 'mensagem apagada (aviso de mensagem apagada)',
    run: async ({ mod }) => {
      await send(mod, CHAT_TEXT.deleted);
      await messageAction(mod, CHAT_TEXT.deleted, e.deleteMessageButton);
      await mod.waitAndClick(e.confirmDeleteChatMessageButton);
      await mod.page.waitForTimeout(1000);
    },
  },
  {
    id: 'participant-left',
    description: 'um terceiro participante manda mensagem e sai (rótulo "offline" no chat)',
    run: async ({ users, context }) => {
      await users.initUserPage2(context, { fullName: 'Saiu da sala' });
      const left = users.userPage2;
      try {
        await send(left, CHAT_TEXT.left);
      } finally {
        await left.page.close();
      }
    },
  },
  {
    id: 'talking',
    description: 'participante com o microfone aberto falando (microfone falso do navegador)',
    run: async ({ att, mod }) => {
      await joinMutedMicrophone(att);
      await att.waitAndClick(e.unmuteMicButton);
      const talking = await mod.page
        .locator(`${e.isTalking}, ${e.talkingIndicator}`)
        .first()
        .waitFor({ timeout: ELEMENT_WAIT_LONGER_TIME })
        .then(() => true)
        .catch(() => false);
      return talking
        ? 'indicador de fala visível'
        : 'not possible: no talking indicator (fake microphone not detected as speech)';
    },
  },
  {
    id: 'raised-hand',
    description: 'participante com a mão levantada',
    run: ({ att }) => att.waitAndClick(e.raiseHandBtn),
  },
  {
    id: 'reaction',
    description: 'participante com uma reação',
    run: async ({ att }) => {
      await att.waitAndClick(e.reactionsButton);
      await att.page.locator(e.singleReactionButton).first().click();
      await pressEscape(att.page);
    },
  },
  {
    id: 'muted-alert',
    description: 'moderador mudo falando (aviso "Click to unmute")',
    run: async ({ mod }) => {
      await joinMutedMicrophone(mod);
      const alert = mod.page.getByText(/to unmute yourself|para (ativar|abrir)/i).first();
      const shown = await alert
        .waitFor({ timeout: ELEMENT_WAIT_LONGER_TIME })
        .then(() => true)
        .catch(() => false);
      return shown
        ? 'aviso de mudo visível'
        : 'not possible: the muted alert did not show (no speech detected while muted)';
    },
  },
  {
    id: 'recording-toast',
    description: 'aviso persistente de confirmação de gravação aberto (toast sem fechamento automático)',
    run: async ({ mod }) => {
      if (!(await mod.checkElement(e.recordingIndicator))) return 'not possible: meeting not created with record=true';
      await mod.waitAndClick(e.recordingIndicator);
      await mod.hasElement(e.confirmRecordingButton, 'should ask to confirm the recording');
      await mod.page.mouse.move(1, 1);
      return 'toast de confirmação aberto';
    },
  },
];

/** Runs the content steps (all, or the ids given) in order and notes what each one left on screen. */
export async function prepareContent(rec: AuditRecorder, actors: RoomActors, ids?: string[]) {
  const results: Array<{ id: string; description: string; ok: boolean; note?: string }> = [];
  for (const step of CONTENT_STEPS.filter((s) => !ids || ids.includes(s.id))) {
    try {
      const note = await step.run(actors);
      const possible = !(typeof note === 'string' && note.startsWith('not possible'));
      results.push({ id: step.id, description: step.description, ok: possible, ...(note ? { note } : {}) });
    } catch (err) {
      results.push({ id: step.id, description: step.description, ok: false, note: errorMessage(err, { max: 200 }) });
      await pressEscape(actors.mod.page);
    }
  }
  rec.note('content', results);
  return results;
}
