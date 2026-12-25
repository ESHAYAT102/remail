import { getMailHostname } from "@/lib/env";
import { MailError } from "@/lib/mail/errors";
import { verifyRecords } from "@/lib/dns/doh";
import { parseZoneFile, synthesizeZone } from "@/lib/dns/parse-zone";
import { summarizeRequiredDnsChecks } from "@/lib/dns/records";
import {
  getUserDomain,
  listUserDomains,
  saveUserDomain,
  setMailboxSecret,
} from "@/lib/data/accounts";
import {
  deleteDemoDraft,
  deleteDemoCollection,
  listDemoCollections,
  saveDemoCollection,
  saveDemoReply,
  saveDemoSent,
  saveDemoThreadFlags,
  saveDemoThreadFolder,
} from "@/lib/demo/store";
import type { SessionUser } from "@/lib/session";
import { folderCollectionTransfer } from "@/lib/mail/collections";
import type { DomainProvider, MailProvider } from "@/lib/mail/provider";
import type {
  ComposeInput,
  DomainSetup,
  MailAccount,
  MailCollection,
  MailViewId,
  Message,
  ThreadDetail,
} from "@/lib/mail/types";
import { collectionViewId, isMailFolder } from "@/lib/mail/routes";
import { demoCatalog, demoMailbox, listDemoThreads } from "./mailbox";
import { demoMessage } from "./message";

function newThread(message: Message, folder: "drafts" | "sent"): ThreadDetail {
  return {
    id: message.threadId,
    draftId: folder === "drafts" ? message.id : undefined,
    folder,
    subject: message.subject || "(no subject)",
    from: message.from,
    snippet: message.snippet,
    date: message.date,
    unread: false,
    hasAttachment: message.attachments.some((file) => !file.inline),
    messageCount: 1,
    messages: [message],
  };
}

export function createDemoProvider(
  user: SessionUser,
  account: MailAccount,
): MailProvider & DomainProvider {
  const mailbox = async () => demoMailbox(user, await demoCatalog());

  async function move(id: string, destination: MailViewId) {
    const thread = (await mailbox()).find((item) => item.id === id);
    if (!thread || thread.draftId || thread.folder === destination) return false;
    saveDemoThreadFolder(user.id, id, destination);
    return true;
  }

  const provider: MailProvider & DomainProvider = {
    account,

    async getMailbox() {
      return {
        email: account.email,
        name: account.displayName,
        connector: account.connector,
      };
    },

    async listThreads(folder, query) {
      return listDemoThreads(await mailbox(), folder, query);
    },

    async getThread(id: string) {
      const found = (await mailbox()).find((thread) => thread.id === id);
      return found ? structuredClone(found) : null;
    },

    async getFolderCounts() {
      const counts = { inbox: 0, smart: 0, starred: 0, sent: 0, drafts: 0, spam: 0, trash: 0, archived: 0 };
      for (const thread of await mailbox()) {
        if (!thread.unread) continue;
        if (isMailFolder(thread.folder)) counts[thread.folder]++;
        if (thread.favorite && !["drafts", "spam", "trash", "starred"].includes(thread.folder)) {
          counts.starred++;
        }
      }
      counts.smart = counts.inbox;
      return counts;
    },

    async listCollections() {
      const threads = await mailbox();
      return listDemoCollections(user.id)
        .map((collection) => {
          const matchingThreads = threads.filter(
            (thread) => thread.folder === collectionViewId(collection.id),
          );
          return {
            ...collection,
            total: matchingThreads.length,
            unread: matchingThreads.filter((thread) => thread.unread).length,
          };
        })
        .sort((left, right) => left.name.localeCompare(right.name));
    },

    async createCollection(name: string) {
      const collections = listDemoCollections(user.id);
      if (
        collections.some(
          (collection) =>
            collection.name.localeCompare(name, undefined, {
              sensitivity: "accent",
            }) === 0,
        )
      ) {
        throw new Error("A folder with this name already exists.");
      }
      const collection: MailCollection = {
        id: `demo_${crypto.randomUUID()}`,
        name,
        kind: "folder",
        total: 0,
        unread: 0,
      };
      return saveDemoCollection(user.id, collection);
    },

    async renameCollection(id: string, name: string) {
      const collections = listDemoCollections(user.id);
      const collection = collections.find((item) => item.id === id);
      if (!collection) throw new Error("Folder not found.");
      if (
        collections.some(
          (item) =>
            item.id !== id &&
            item.name.localeCompare(name, undefined, {
              sensitivity: "accent",
            }) === 0,
        )
      ) {
        throw new Error("A folder with this name already exists.");
      }
      return saveDemoCollection(user.id, { ...collection, name });
    },

    async deleteCollection(id: string) {
      return deleteDemoCollection(user.id, id);
    },

    async setThreadCollection(
      id: string,
      collectionId: string,
      selected: boolean,
      fromView: MailViewId,
    ) {
      const thread = (await mailbox()).find((item) => item.id === id);
      if (!thread || thread.draftId) return false;
      const collection = listDemoCollections(user.id).find(
        (item) => item.id === collectionId,
      );
      if (!collection) return false;
      const transfer = folderCollectionTransfer(
        collection.id,
        selected,
        fromView,
      );
      if (!selected && thread.folder !== transfer.source) return false;
      saveDemoThreadFolder(user.id, id, transfer.destination);
      return true;
    },

    async getAttachment(id: string) {
      for (const thread of await mailbox()) {
        const file = thread.messages
          .flatMap((message) => message.attachments)
          .find((attachment) => attachment.id === id);
        if (file?.content === undefined) continue;
        const bytes =
          typeof file.content === "string"
            ? Buffer.from(file.content, "base64")
            : Buffer.from(
                file.content instanceof ArrayBuffer
                  ? new Uint8Array(file.content)
                  : file.content,
              );
        return {
          bytes,
          mimeType: file.mimeType,
          filename: file.filename,
        };
      }
      return null;
    },

    async setThreadUnread(id: string, unread: boolean, readThrough?: Date) {
      const thread = (await mailbox()).find((item) => item.id === id);
      if (!thread || thread.draftId) return false;
      if (!unread && readThrough && Date.parse(thread.date) > +readThrough) return true;
      saveDemoThreadFlags(user.id, id, { unread });
      return true;
    },

    async archiveThread(id) {
      return move(id, "archived");
    },

    async setThreadStarred(id: string, starred: boolean) {
      const thread = (await mailbox()).find((item) => item.id === id);
      if (!thread || thread.draftId) return false;
      saveDemoThreadFlags(user.id, id, { favorite: starred });
      return true;
    },

    async moveThread(id, destination) {
      return move(id, destination);
    },

    async send(input: ComposeInput) {
      const sourceId = input.forwardOf ?? input.inReplyTo;
      const threads = sourceId || input.draftVersion ? await mailbox() : [];
      const source = sourceId
        ? threads.find((thread) =>
            !thread.draftId && thread.messages.some((message) => message.id === sourceId))
        : undefined;
      const original = input.forwardOf
        ? source?.messages.find((message) => message.id === input.forwardOf)
        : undefined;
      if (input.forwardOf && !original) {
        throw new MailError("The original message could not be found.");
      }
      const reply = !input.forwardOf && source;
      const threadId = reply ? reply.id : `thr_${crypto.randomUUID()}`;
      const message = demoMessage(user, account.email, input, `msg_${crypto.randomUUID()}`, threadId, original);
      const draft = input.draftVersion
        ? threads.find((thread) => thread.draftId === input.draftId)
        : undefined;
      const draftId = !input.draftVersion || draft?.date === input.draftVersion
        ? input.draftId
        : undefined;
      if (reply) saveDemoReply(user.id, message, draftId);
      else saveDemoSent(user.id, newThread(message, "sent"), draftId);
      return { id: message.id, threadId, sentAt: message.date };
    },

    async saveDraft(input) {
      const id = input.id ?? `draft_${crypto.randomUUID()}`;
      if (input.id && !(await mailbox()).some((thread) => thread.draftId === id)) {
        throw new MailError("Draft not found.");
      }
      const message = demoMessage(user, account.email, input, id, id);
      message.draftContext = {
        inReplyTo: input.inReplyTo,
        threadId: input.threadId,
        forwardOf: input.forwardOf,
        sendId: input.sendId,
      };
      saveDemoSent(user.id, newThread(message, "drafts"));
      return { id, version: message.date };
    },

    async deleteDraft(id) {
      if (!(await mailbox()).some((thread) => thread.draftId === id)) return false;
      deleteDemoDraft(user.id, id);
      return true;
    },

    async listDomains() {
      return listUserDomains(user);
    },

    async addDomain(name: string, mailboxLocalPart: string, password?: string) {
      const id = `dom_${name.replace(/\W/g, "_")}`;
      const zone = synthesizeZone(name, getMailHostname());
      const records = parseZoneFile(zone);
      const setup: DomainSetup = {
        id,
        name,
        status: "pending",
        records,
        checks: records.map((record) => ({ ...record, ok: false })),
        mailbox: `${mailboxLocalPart}@${name}`,
      };
      if (password) await setMailboxSecret(user, setup.mailbox ?? user.email, password);
      return saveUserDomain(user, setup);
    },

    async verifyDomain(id: string) {
      const current = await getUserDomain(user, id);
      if (!current) throw new Error("Domain not found");
      const checks = await verifyRecords(current.records, current.name);
      const required = summarizeRequiredDnsChecks(checks, current.name);
      const status: DomainSetup["status"] =
        required.ready ? "ok" : required.okCount > 0 ? "partial" : "pending";
      return saveUserDomain(user, {
        ...current,
        checks,
        status,
        lastCheckedAt: new Date().toISOString(),
      });
    },
  };
  return provider;
}
