import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { DraftRoute, ThreadRoute } from "@/components/shell/app-shell";
import {
  pageSearchToParams,
  threadQueryFromSearch,
} from "@/lib/mail/query-params";
import {
  isKnownMailView,
  isMailFolder,
  mailViewFromSegment,
} from "@/lib/mail/routes";
import { loadMailCollections, loadThreadDetail } from "@/lib/mail/server";

type Props = {
  params: Promise<{ accountId: string; folder: string; threadId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
};

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { accountId, threadId } = await params;
  const detail = await loadThreadDetail(accountId, threadId);
  return { title: detail?.subject || "Conversation" };
}

export default async function AccountThreadPage({
  params,
  searchParams,
}: Props) {
  const { accountId, folder: folderSegment, threadId } = await params;
  const folder = mailViewFromSegment(folderSegment);
  if (!folder) notFound();
  const detailPromise = loadThreadDetail(accountId, threadId);
  const collections = isMailFolder(folder)
    ? []
    : await loadMailCollections(accountId);
  if (!isKnownMailView(folder, collections)) notFound();
  const search = pageSearchToParams(await searchParams);
  const query = threadQueryFromSearch(search);
  const detail = await detailPromise;
  if (!detail) notFound();

  if (detail.draftId) return <DraftRoute detail={detail} />;

  return <ThreadRoute folder={folder} detail={detail} query={query} />;
}
