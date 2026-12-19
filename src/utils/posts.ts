import type { CollectionEntry } from "astro:content";

export type BlogPost = CollectionEntry<"blog">;

export function sortByDateDesc(posts: BlogPost[]): BlogPost[] {
  return [...posts].sort(
    (a, b) => b.data.pubDate.valueOf() - a.data.pubDate.valueOf(),
  );
}

// 归档、侧栏、上下篇共用顺序。有章节的系列从导读开始，独立复盘沿用归档的倒序。
export function seriesPostsSorted(posts: BlogPost[], series: string): BlogPost[] {
  const entries = posts.filter((post) => post.data.series === series);
  const numbered = entries.some((post) => /\/00-/.test(post.id));
  const order = (p: BlogPost) => p.data.seriesOrder ?? Number.POSITIVE_INFINITY;
  return entries.sort((a, b) =>
    order(a) - order(b) ||
    (numbered ? 0 : b.data.pubDate.valueOf() - a.data.pubDate.valueOf()) ||
    a.id.localeCompare(b.id),
  );
}

export interface ReadStats {
  minutes: number;
  words: number;
}

// 中英文混排阅读时长：CJK 按字、其余按词，约 320 字/分钟
export function readStats(markdown: string): ReadStats {
  const text = markdown
    .replace(/```[\s\S]*?```/g, " ") // 去掉代码块
    .replace(/`[^`]*`/g, " ")
    .replace(/!?\[[^\]]*\]\([^)]*\)/g, " ") // 去掉图片/链接语法
    .replace(/[#>*_~|-]/g, " ");
  const cjk = (text.match(/[一-龥぀-ヿ]/g) || []).length;
  const latin = (text.match(/[A-Za-z0-9]+/g) || []).length;
  const words = cjk + latin;
  const minutes = Math.max(1, Math.round(words / 320));
  return { minutes, words };
}

export interface SiteStats {
  posts: number;
  words: number;
  days: number;
}

// 站点累计统计：文章数、总字数、自第一篇起的记录天数
export function siteStats(posts: BlogPost[]): SiteStats {
  const words = posts.reduce((sum, p) => sum + readStats(p.body ?? "").words, 0);
  const earliest = posts.reduce(
    (min, p) => Math.min(min, p.data.pubDate.valueOf()),
    Date.now(),
  );
  const days = Math.max(1, Math.round((Date.now() - earliest) / 86400000));
  return { posts: posts.length, words, days };
}

export interface TocEntry {
  depth: number;
  slug: string;
  text: string;
}

// 仅保留 h2/h3 作为目录
export function buildToc(
  headings: { depth: number; slug: string; text: string }[],
): TocEntry[] {
  return headings.filter((h) => h.depth === 2 || h.depth === 3);
}
