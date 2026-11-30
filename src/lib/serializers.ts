import type { Match, MatchStatus, News, Photo, Tournament } from '@prisma/client';

type MatchWithRelations = Match & {
  tournament?: Pick<Tournament, 'id' | 'name'> | null;
  photos?: Photo[];
};

const statusMap: Record<MatchStatus, string> = {
  UPCOMING: 'upcoming',
  LIVE: 'live',
  COMPLETED: 'completed',
  HIGHLIGHTS: 'highlights',
};

export function serializeTournament(t: Tournament) {
  return {
    id: t.id,
    name: t.name,
    description: t.description,
    thumbnailUrl: t.thumbnail,
    thumbnail: t.thumbnail,
    startDate: t.startDate.toISOString(),
    endDate: t.endDate.toISOString(),
    featured: t.featured,
    dailyUpdate: t.dailyUpdate,
    published: t.published,
    status:
      t.endDate < new Date()
        ? 'completed'
        : t.startDate > new Date()
          ? 'upcoming'
          : 'live',
    createdAt: t.createdAt.toISOString(),
    updatedAt: t.updatedAt.toISOString(),
  };
}

export function serializePhoto(p: Photo) {
  return {
    id: p.id,
    matchId: p.matchId,
    imageUrl: p.imageUrl,
    caption: p.caption,
    sortOrder: p.sortOrder,
    published: p.published,
    createdAt: p.createdAt.toISOString(),
    updatedAt: p.updatedAt.toISOString(),
  };
}

function serializeMatchInternal(
  m: MatchWithRelations,
  includeUnpublishedPhotos: boolean,
) {
  const photos = (m.photos ?? [])
    .filter((p) => includeUnpublishedPhotos || p.published)
    .sort((a, b) => a.sortOrder - b.sortOrder)
    .map(serializePhoto);

  return {
    id: m.id,
    tournamentId: m.tournamentId,
    tournamentName: m.tournament?.name ?? '',
    teamA: m.teamA,
    teamB: m.teamB,
    startAt: m.startAt.toISOString(),
    date: m.startAt.toISOString(),
    time: m.startAt.toISOString(),
    venue: m.venue,
    thumbnailUrl: m.thumbnail,
    thumbnail: m.thumbnail,
    description: m.description,
    status: statusMap[m.status],
    videoSource: m.videoSource,
    youtubeId: m.youtubeVideoId,
    youtubeVideoId: m.youtubeVideoId,
    videoFileUrl: m.videoFileUrl,
    featured: m.featured,
    dailyUpdate: m.dailyUpdate,
    published: m.published,
    views: m.views,
    photos,
    createdAt: m.createdAt.toISOString(),
    updatedAt: m.updatedAt.toISOString(),
  };
}

export function serializeMatch(m: MatchWithRelations) {
  return serializeMatchInternal(m, false);
}

export function serializeMatchAdmin(m: MatchWithRelations) {
  return serializeMatchInternal(m, true);
}

export function serializeNews(n: News) {
  return {
    id: n.id,
    title: n.title,
    description: n.description,
    contentType: n.contentType,
    videoSource: n.videoSource,
    thumbnailUrl: n.thumbnail,
    thumbnail: n.thumbnail,
    youtubeId: n.youtubeVideoId,
    youtubeVideoId: n.youtubeVideoId,
    videoFileUrl: n.videoFileUrl,
    publishedAt: n.publishedAt.toISOString(),
    featured: n.featured,
    dailyUpdate: n.dailyUpdate,
    published: n.published,
    views: n.views,
    status: n.published ? 'published' : 'unpublished',
    createdAt: n.createdAt.toISOString(),
    updatedAt: n.updatedAt.toISOString(),
  };
}
