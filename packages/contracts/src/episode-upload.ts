import type {
  EpisodeUploadBatch,
  EpisodeUploadEntry,
  EpisodeUploadTarget,
} from './index';

export const maxDramaEpisodes = 500;
export const maxEpisodeBatch = 50;
export const maxEpisodeNo = 10000;

type UploadMode = 'filename' | 'order';
type ExistingEpisode = EpisodeUploadTarget & {
  title: string;
  hasMedia: boolean;
};
export type EpisodeUploadMatch = {
  episodeNo: number | null;
  existing: ExistingEpisode | null;
  issue: string | null;
  fromFilename: boolean;
};

export const episodeUploadFilenameHint =
  '支持 E01.mp4、剧名 - E01.mp4、剧名-01.mp4 和剧名-01-mp4。';

export function videoFilename(name: string) {
  const extension = /(?:\.|-)(mp4|mov)$/i.exec(name);
  if (!extension) return null;
  return {
    stem: name.slice(0, extension.index).trim(),
    mimeType:
      extension[1]?.toLowerCase() === 'mov' ? 'video/quicktime' : 'video/mp4',
  };
}

function episodeFromFilename(name: string) {
  const stem = videoFilename(name)?.stem ?? '';
  const match =
    /^(?:(.+?)\s*-\s*)?E(\d{2})$/i.exec(stem) ??
    /^(.+?)\s*-\s*(\d{2})$/.exec(stem);
  return match
    ? { dramaTitle: match[1]?.trim() ?? '', episodeNo: Number(match[2]) }
    : null;
}

function normalizedTitle(title: string) {
  return title.normalize('NFC').trim().replace(/\s+/g, ' ').toLowerCase();
}

export function planEpisodeUploads(
  filenames: string[],
  dramaTitle: string,
  episodes: ExistingEpisode[],
  mode: UploadMode,
) {
  const title = normalizedTitle(dramaTitle);
  const existing = new Map(
    episodes.map((episode) => [episode.episodeNo, episode]),
  );
  const parsed = filenames.map((name) =>
    mode === 'filename' ? episodeFromFilename(name) : null,
  );
  const claimed = new Map<number, number>();
  for (const match of parsed) {
    if (
      !match ||
      !match.episodeNo ||
      (match.dramaTitle && normalizedTitle(match.dramaTitle) !== title)
    )
      continue;
    claimed.set(match.episodeNo, (claimed.get(match.episodeNo) ?? 0) + 1);
  }
  let nextEpisode = Math.max(0, ...existing.keys()) + 1;
  const matches = parsed.map((match): EpisodeUploadMatch => {
    if (match) {
      const { episodeNo, dramaTitle } = match;
      const issue = !episodeNo
        ? '集号必须大于 0'
        : dramaTitle && normalizedTitle(dramaTitle) !== title
          ? '文件中的剧名与当前剧目不一致'
          : (claimed.get(episodeNo) ?? 0) > 1
            ? `多个文件匹配第 ${episodeNo} 集`
            : null;
      return {
        episodeNo: episodeNo || null,
        existing: issue ? null : (existing.get(episodeNo) ?? null),
        issue,
        fromFilename: true,
      };
    }
    while (claimed.has(nextEpisode)) nextEpisode++;
    if (nextEpisode > maxEpisodeNo)
      return {
        episodeNo: null,
        existing: null,
        issue: '已达到最大集号',
        fromFilename: false,
      };
    return {
      episodeNo: nextEpisode++,
      existing: null,
      issue: null,
      fromFilename: false,
    };
  });
  const created = matches.filter(
    (match) => !match.issue && !match.existing,
  ).length;
  return {
    matches,
    error:
      episodes.length + created > maxDramaEpisodes
        ? '剩余可新建的分集数不足，请移除部分文件。'
        : null,
    needsConfirmation: matches.some((match) => match.existing?.hasMedia),
  };
}

export function episodeUploadLabel(match: EpisodeUploadMatch) {
  if (match.issue) return match.issue;
  if (match.existing?.hasMedia) return '已有视频，上传后提交新版待审核';
  if (match.existing) return '匹配已有分集';
  return match.fromFilename ? '按文件名新建' : '按列表顺序追加';
}

export function episodeReplacementKey(
  matches: EpisodeUploadMatch[],
  fileIds: string[],
) {
  return JSON.stringify(
    matches.flatMap(({ existing }, index) =>
      existing?.hasMedia
        ? [[fileIds[index], existing.id, existing.rowVersion]]
        : [],
    ),
  );
}

export function episodeUploadEntries(
  matches: EpisodeUploadMatch[],
  titles: string[],
  confirmReplacement: boolean,
): EpisodeUploadEntry[] {
  return matches.map(({ issue, episodeNo, existing }, index) => {
    const title = existing?.title ?? titles[index]?.trim();
    if (issue || !episodeNo) throw new Error(issue ?? '无法确定分集');
    if (!title) throw new Error('请填写新分集的标题');
    if (existing?.hasMedia && !confirmReplacement)
      throw new Error('请确认已有视频的分集将提交新版');
    return {
      episodeNo,
      title,
      target: existing
        ? {
            id: existing.id,
            rowVersion: existing.rowVersion,
            ...(existing.hasMedia ? { replaceMedia: true } : {}),
          }
        : null,
    };
  });
}

export function matchesEpisodeUploadBatch(
  result: EpisodeUploadBatch,
  entries: EpisodeUploadEntry[],
) {
  return (
    result?.episodes?.length === entries.length &&
    entries.every((entry, index) => {
      const episode = result.episodes[index];
      return (
        episode?.episodeNo === entry.episodeNo &&
        !!episode.id &&
        !!episode.rowVersion &&
        (!entry.target ||
          (episode.id === entry.target.id &&
            episode.rowVersion === entry.target.rowVersion))
      );
    })
  );
}
