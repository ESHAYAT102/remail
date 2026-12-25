import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { FolderRoute } from "@/components/shell/app-shell";
import {
  pageSearchToParams,
  threadQueryFromSearch,
  threadQueryToSearch,
} from "@/lib/mail/query-params";
import {
  folderTitle,
  isKnownMailView,
  isMailFolder,
  mailViewFromSegment,
} from "@/lib/mail/routes";
import { loadFolderPage, loadMailCollections } from "@/lib/mail/server";

type Props = {
  params: Promise<{ accountId: string; folder: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
};

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { accountId, folder: folderSegment } = await params;
  const folder = mailViewFromSegment(folderSegment);
  if (!folder) return { title: "Mail" };
  const collections = isMailFolder(folder)
    ? []
    : await loadMailCollections(accountId);
  return { title: folderTitle(folder, collections) };
}

export default async function AccountFolderPage({
  params,
  searchParams,
}: Props) {
  const { accountId, folder: folderSegment } = await params;
  const folder = mailViewFromSegment(folderSegment);
  if (!folder) notFound();
  const collections = isMailFolder(folder)
    ? []
    : await loadMailCollections(accountId);
  if (!isKnownMailView(folder, collections)) notFound();
  const search = pageSearchToParams(await searchParams);
  const query = threadQueryFromSearch(search);
  const queryString = threadQueryToSearch({
    ...query,
    limit: undefined,
    offset: 0,
  }).toString();
  const initialPage = await loadFolderPage(accountId, folder, queryString);

  return (
    <FolderRoute
      key={`${accountId}:${folder}`}
      folder={folder}
      title={folderTitle(folder, collections)}
      initialPage={initialPage}
      query={query}
    />
  );
}
