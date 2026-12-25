import { execSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { describe, it, expect, beforeAll } from "vitest";
import { toSlug } from "../lib/filters.mjs";
import { ROOT, SITE_DIR, loadNotes, loadPosts, loadSite, loadWorks, newestPost, escapeHtml } from "./helpers.mjs";

// 跑完整 production build 後對 _site/ 產物做 smoke 檢查
const posts = loadPosts();
const notes = loadNotes();
const works = loadWorks();
const site = loadSite();
const topics = JSON.parse(fs.readFileSync(path.join(ROOT, "src", "_data", "topics.json"), "utf8"));
const read = (p) => fs.readFileSync(path.join(SITE_DIR, p), "utf8");
const exists = (p) => fs.existsSync(path.join(SITE_DIR, p));
const postOutputPath = (post) => post.file.replace(/^src\//, "").replace(/\.md$/, "/index.html");
const postUrl = (post) => `/${postOutputPath(post).replace(/index\.html$/, "")}`;
const noteOutputPath = (note) => note.file.replace(/^src\//, "").replace(/\.md$/, "/index.html");
const noteUrl = (note) => `/${noteOutputPath(note).replace(/index\.html$/, "")}`;
const jsonLd = (html) => [...html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)]
  .map((match) => JSON.parse(match[1]));

beforeAll(() => {
  execSync("npm run build", { cwd: ROOT, stdio: "pipe" });
}, 180_000);

describe("build output", () => {
  it("CNAME 是 imfw.io（自訂網域靠它活著）", () => {
    expect(read("CNAME").trim()).toBe("imfw.io");
  });

  it("首頁包含最新一篇文章", () => {
    expect(read("index.html")).toContain(escapeHtml(newestPost(posts).data.title));
  });

  it("主題入口與文章彙整頁提供完整的站內探索路徑", () => {
    const home = read("index.html");
    expect(home).toContain('href="/topics/"');
    expect(home).toContain('href="/archive/"');
    expect(home).toContain('href="/works/"');

    const topicIndex = read("topics/index.html");
    const archive = read("archive/index.html");
    for (const topic of topics) {
      expect(topicIndex).toContain(`href="/topics/${topic.slug}/"`);
      expect(topicIndex).toContain(escapeHtml(topic.description));
      expect(Array.isArray(topic.noteUrls), `主題 ${topic.slug} 缺 noteUrls 陣列`).toBe(true);
      expect(new Set(topic.noteUrls).size, `主題 ${topic.slug} 的 noteUrls 重複`).toBe(topic.noteUrls.length);

      const countText = [
        topic.noteUrls.length > 0 ? `${topic.noteUrls.length} 個概念` : null,
        topic.postUrls.length > 0 ? `${topic.postUrls.length} 篇文章` : null,
      ].filter(Boolean).join("、");
      if (countText) {
        expect(topicIndex).toContain(`查看 ${countText}`);
      }

      const topicPage = read(`topics/${topic.slug}/index.html`);
      for (const url of topic.postUrls) {
        const post = posts.find((item) => postUrl(item) === url);
        expect(post, `主題 ${topic.slug} 引用了不存在的文章 ${url}`).toBeTruthy();
        expect(topicPage).toContain(`href="${url}"`);
        expect(topicPage).toContain(escapeHtml(post.data.title));
      }
      for (const url of topic.noteUrls ?? []) {
        const note = notes.find((item) => noteUrl(item) === url);
        expect(note, `主題 ${topic.slug} 引用了不存在的筆記 ${url}`).toBeTruthy();
        expect(topicPage).toContain(`href="${url}"`);
        expect(topicPage).toContain(escapeHtml(note.data.title));
      }
    }
    expect(topicIndex).not.toMatch(/查看 0 (?:個概念|篇文章)/);

    for (const post of posts) {
      expect(archive, `彙整頁缺少 ${postUrl(post)}`).toContain(`href="${postUrl(post)}"`);
    }

    const allUrls = new Set([...posts.map(postUrl), ...notes.map(noteUrl)]);
    for (const note of notes) {
      for (const related of note.data.related) {
        expect(allUrls, `${note.file} 的 related URL 不存在：${related}`).toContain(related);
      }
    }
    const assignedNotes = new Set(topics.flatMap((topic) => topic.noteUrls ?? []));
    expect(assignedNotes).toEqual(new Set(notes.map(noteUrl)));
  });

  it("作品庫提供可直接使用的入口，並隱藏空分類", () => {
    const html = read("works/index.html");
    const populatedCategories = new Set(works.items.map((work) => work.category));

    for (const category of works.categories) {
      if (populatedCategories.has(category.id)) {
        expect(html).toContain(escapeHtml(category.title));
        expect(html).toContain(escapeHtml(category.description));
      } else {
        expect(html).not.toContain(`id="works-${category.id}"`);
      }
    }

    for (const work of works.items) {
      expect(html).toContain(`data-work-id="${work.id}"`);
      expect(html).toContain(escapeHtml(work.title));
      expect(html).toContain(escapeHtml(work.description));
      expect(html).toContain(`href="${work.primaryAction.url}"`);
      expect(html).toContain('target="_blank"');
      expect(html).toContain('rel="noopener"');
      for (const tag of work.tags) {
        expect(html).toContain(escapeHtml(tag));
      }
      if (work.installCommand) {
        expect(html).toContain(escapeHtml(work.installCommand));
      }
      if (work.relatedPost) {
        expect(html).toContain(`href="${work.relatedPost}"`);
      }
      if (work.image) {
        expect(html).toContain("<picture>");
        expect(html).toContain(`alt="${escapeHtml(work.imageAlt)}"`);
      }
    }
  });

  it("關於頁與作品頁連到 imfw.dev 的四個工具網站", () => {
    for (const page of ["about/index.html", "works/index.html"]) {
      for (const host of ["imfw.dev", "labor.imfw.dev", "ticket.imfw.dev", "link-cleaner.imfw.dev"]) {
        expect(read(page), page).toContain(`href="https://${host}/"`);
      }
    }
  });

  it("作品庫進入 sitemap 與 llms.txt，但不成為文章或 Garden 內容", () => {
    expect(read("sitemap.xml")).toContain("<loc>https://imfw.io/works/</loc>");
    const llms = read("llms.txt");
    expect(llms).toContain("## Works and Agent Skills");
    expect(llms).toContain("https://imfw.io/works/");
    for (const work of works.items) {
      expect(llms).toContain(`### ${work.title}`);
      expect(llms).toContain(work.primaryAction.url);
      expect(read("index.html")).not.toContain(`data-work-id="${work.id}"`);
      expect(read("archive/index.html")).not.toContain(`data-work-id="${work.id}"`);
      expect(read("feed.xml")).not.toContain(`data-work-id="${work.id}"`);
    }
  });

  it("Garden note 頁提供成熟度、TechArticle、相關內容與反向連結", () => {
    const note = notes.find((item) => noteUrl(item) === "/notes/container-isolation-model/");
    const html = read(noteOutputPath(note));
    expect(html).toContain("成長中");
    expect(html).toContain("@type\": \"TechArticle\"");
    expect(html).toContain('href="/notes/rootless-containers/"');
    expect(html).toContain('href="/posts/2026/2026-07-21-what-is-containerization/"');
    expect(html).toContain("知識花園");
  });

  it("Garden notes 進入 sitemap 與 llms.txt，但不混入首頁、archive 或 RSS", () => {
    const noteUrlValue = "/notes/container-isolation-model/";
    expect(read("sitemap.xml")).toContain(`https://imfw.io${noteUrlValue}`);
    expect(read("llms.txt")).toContain("## Knowledge Notes");
    expect(read("llms.txt")).toContain(`https://imfw.io${noteUrlValue}`);
    expect(read("index.html")).not.toContain(noteUrlValue);
    expect(read("archive/index.html")).not.toContain(noteUrlValue);
    expect(read("feed.xml")).not.toContain(noteUrlValue);
  });

  it("主題文章會連回主題入口並提供同主題延伸閱讀", () => {
    const topic = topics.find((item) => item.postUrls.length > 1);
    const currentUrl = topic.postUrls[0];
    const currentPost = posts.find((post) => postUrl(post) === currentUrl);
    const html = read(postOutputPath(currentPost));

    expect(html).toContain(`href="/topics/${topic.slug}/"`);
    expect(html).toContain("延伸閱讀");
    expect(topic.postUrls.slice(1).some((url) => html.includes(`href="${url}"`))).toBe(true);
  });

  it("404 頁、llms.txt 存在", () => {
    expect(exists("404.html")).toBe(true);
    expect(exists("llms.txt")).toBe(true);
  });

  it("共用 SEO metadata 使用正式站絕對網址", () => {
    const home = read("index.html");
    expect(home).toContain("<title>Web 開發、API、自動化與 Docker 實作筆記 - FW Blog</title>");
    expect(home).toContain('<meta name="description" content="FW 的繁體中文技術部落格，分享 Web 開發、API 整合、自動化、Docker 與靜態網站的實作經驗、踩坑紀錄和可重現的技術研究。">');
    expect(home).toContain('<link rel="canonical" href="https://imfw.io/">');
    expect(home).toContain('<meta property="og:url" content="https://imfw.io/">');
    expect(home).toContain('<meta property="og:image" content="https://imfw.io/assets/images/og-default.png">');
    expect(home).toContain('<meta name="twitter:card" content="summary_large_image">');
    expect(home).toContain('href="https://imfw.io/feed.xml"');
    expect(home).not.toContain('name="google-site-verification"');
    expect(home).toContain('<meta name="msvalidate.01" content="543C842E7A8211188B337FE85195010F">');
  });

  it("共用 head 發布品牌 favicon 與 theme-color", () => {
    const home = read("index.html");
    expect(home).toContain('<meta name="theme-color" content="#155dfc">');
    expect(home).toContain('<link rel="icon" href="/favicon.svg" type="image/svg+xml">');
    expect(home).toContain('<link rel="icon" href="/favicon.ico" sizes="any">');
    expect(home).toContain('<link rel="apple-touch-icon" href="/apple-touch-icon.png">');

    const svg = read("favicon.svg");
    expect(svg).toContain('viewBox="0 0 64 64"');
    expect(svg).toContain('fill="#155dfc"');

    const ico = fs.readFileSync(path.join(SITE_DIR, "favicon.ico"));
    expect(ico.subarray(0, 4)).toEqual(Buffer.from([0, 0, 1, 0]));
    expect(ico.readUInt16LE(4)).toBe(3);

    const appleIcon = fs.readFileSync(path.join(SITE_DIR, "apple-touch-icon.png"));
    expect(appleIcon.subarray(1, 4).toString("ascii")).toBe("PNG");
    expect(appleIcon.readUInt32BE(16)).toBe(180);
    expect(appleIcon.readUInt32BE(20)).toBe(180);
  });

  it("文章有獨立摘要、article metadata 與可解析的 BlogPosting JSON-LD", () => {
    const post = newestPost(posts);
    const html = read(postOutputPath(post));
    expect(html).toContain(`<meta name="description" content="${escapeHtml(post.data.description)}">`);
    expect(html).toContain('<meta property="og:type" content="article">');
    expect(html).toContain(`<meta property="article:tag" content="${escapeHtml(post.data.tags[0])}">`);
    expect(html).not.toContain('<meta property="article:tag" content="posts">');

    const schema = jsonLd(html).find((entry) => entry["@type"] === "BlogPosting");
    expect(schema).toMatchObject({
      headline: post.data.title,
      description: post.data.description,
      url: `https://imfw.io/${postOutputPath(post).replace(/index\.html$/, "")}`,
      image: "https://imfw.io/assets/images/og-default.png",
      inLanguage: "zh-TW",
      author: {
        "@id": "https://imfw.io/about/#person",
        name: "FW",
        url: "https://imfw.io/about/",
        sameAs: site.authorSameAs,
      },
    });
    expect(schema.dateModified).toBe(schema.datePublished);
    expect(schema.keywords).toEqual(post.data.tags);
  });

  it("缺 description 的舊文會從正文產生截短摘要", () => {
    const post = posts.find((item) => !item.data.description);
    const html = read(postOutputPath(post));
    const description = html.match(/<meta name="description" content="([^"]*)">/)?.[1];
    expect(description).toBeTruthy();
    expect(description).not.toBe("分享 Web 開發和技術的心得");
    expect(description.length).toBeLessThanOrEqual(160);
  });

  it("文章更新日期會同步到畫面、metadata、JSON-LD 與 sitemap", () => {
    const post = posts.find((item) => item.data.updated && new Date(item.data.updated) > new Date(item.data.date));
    expect(post).toBeTruthy();
    const html = read(postOutputPath(post));
    const updatedIso = new Date(post.data.updated).toISOString();
    const updatedDisplay = updatedIso.slice(0, 10).replace(/(\d{4})-(\d{2})-(\d{2})/, "$1年$2月$3日");
    expect(html).toContain(`<meta property="article:modified_time" content="${updatedIso}">`);
    expect(html).toContain(`更新：<time datetime="${updatedIso}">${updatedDisplay}</time>`);
    const schema = jsonLd(html).find((entry) => entry["@type"] === "BlogPosting");
    expect(schema.dateModified).toBe(updatedIso);
    expect(read("sitemap.xml")).toContain(`<lastmod>${updatedIso}</lastmod>`);
  });

  it("首頁有 WebSite JSON-LD，404 禁止索引", () => {
    const website = jsonLd(read("index.html")).find((entry) => entry["@type"] === "WebSite");
    expect(website).toMatchObject({
      name: "FW Blog",
      url: "https://imfw.io",
      description: "FW 的繁體中文技術部落格，分享 Web 開發、API 整合、自動化、Docker 與靜態網站的實作經驗、踩坑紀錄和可重現的技術研究。",
      inLanguage: "zh-TW",
    });
    expect(read("404.html")).toContain('<meta name="robots" content="noindex, nofollow">');
  });

  it("每個 HTML 頁只有一個 H1，且宣告繁體中文語言", () => {
    const htmlFiles = fs.readdirSync(SITE_DIR, { recursive: true }).filter((file) => file.endsWith(".html"));
    for (const file of htmlFiles) {
      const html = read(file);
      expect(html, `${file} 缺少 html lang`).toContain('<html lang="zh-TW">');
      expect(html.match(/<h1\b/gi)?.length ?? 0, `${file} 的 H1 數量不等於 1`).toBe(1);
    }
  });

  it("作者頁有 ProfilePage JSON-LD", () => {
    const about = read("about/index.html");
    const profile = jsonLd(about).find((entry) => entry["@type"] === "ProfilePage");
    expect(profile).toMatchObject({
      url: "https://imfw.io/about/",
      mainEntity: {
        "@type": "Person",
        "@id": "https://imfw.io/about/#person",
        name: "FW",
        sameAs: site.authorSameAs,
      },
    });
    expect(about).toContain('<picture>');
    expect(about).toContain('alt="FW 戴著橘色帽兜與眼鏡，坐在筆電前撰寫程式。"');
    expect(about).toMatch(/srcset="\/assets\/img\/[^\"]+-300\.webp 300w, \/assets\/img\/[^\"]+-600\.webp 600w, \/assets\/img\/[^\"]+-1024\.webp 1024w"/);
  });

  it("Email 只出現在關於我頁的聯絡按鈕與 ProfilePage JSON-LD", () => {
    const about = read("about/index.html");
    expect(about, "關於我頁缺 mailto 連結").toContain(`href="mailto:${site.authorEmail}"`);

    const profile = jsonLd(about).find((entry) => entry["@type"] === "ProfilePage");
    expect(profile.mainEntity.email).toBe(site.authorEmail);
    expect(profile.mainEntity.sameAs, "email 不得混進 sameAs").not.toContain(site.authorEmail);

    // 文章頁的 author 區塊刻意不帶 email，避免每頁都暴露地址給爬蟲
    const postHtml = read(postOutputPath(newestPost(posts)));
    const posting = jsonLd(postHtml).find((entry) => entry["@type"] === "BlogPosting");
    expect(posting.author.email, "文章 JSON-LD 不應帶 email").toBeUndefined();
    expect(postHtml, "文章頁不應出現 email").not.toContain(site.authorEmail);
  });

  it("社群連結出現在關於我頁的圖示列與全站頁尾", () => {
    const about = read("about/index.html");
    // 關於我頁的圖示列略過 GitHub（已是上方主按鈕），其餘社群都要有無障礙名稱
    for (const item of site.social.filter((entry) => entry.id !== "github")) {
      expect(about, `關於我頁缺 ${item.label} 連結`).toContain(`href="${item.url}" rel="me noopener"`);
      expect(about, `關於我頁的 ${item.label} 缺 aria-label`).toContain(`aria-label="FW 的 ${item.label}"`);
    }

    // 頁尾在每一頁都渲染完整清單（含 GitHub）
    const home = read("index.html");
    for (const item of site.social) {
      expect(home, `首頁頁尾缺 ${item.label} 連結`).toContain(`href="${item.url}" rel="me noopener"`);
    }
  });

  it("feed.xml 是 Atom feed，且第一個 entry 是最新文章", () => {
    const feed = read("feed.xml");
    expect(feed).toMatch(/^<\?xml/);
    expect(feed).toContain("<feed");
    const firstEntryTitle = feed.match(/<entry>\s*<title>([^<]*)<\/title>/)?.[1];
    expect(firstEntryTitle).toBe(escapeHtml(newestPost(posts).data.title));
  });

  it("CSS 已編譯且包含模板用到的 utility", () => {
    const css = read("assets/css/styles.css");
    expect(css.length).toBeGreaterThan(0);
    expect(css).toContain("bg-gray-50");
    expect(exists("assets/css/prism-one-dark.css")).toBe(true);
  });

  it("CSS 連結帶版本參數（cache-busting，繞過 CDN 4 小時快取）", () => {
    const home = read("index.html");
    expect(home).toMatch(/href="\/assets\/css\/styles\.css\?v=[0-9a-z]+"/);
    expect(home).toMatch(/href="\/assets\/css\/prism-one-dark\.css\?v=[0-9a-z]+"/);
  });

  it("文章載入輕量 bootstrap，Lottie heavy player 由本站提供", () => {
    const post = read(postOutputPath(newestPost(posts)));
    expect(post).toMatch(/<script type="module" src="\/assets\/js\/article-lottie\.js\?v=[0-9a-z]+"><\/script>/);
    expect(read("index.html")).not.toContain("article-lottie.js");
    expect(exists("assets/js/article-lottie.js")).toBe(true);
    expect(exists("assets/js/lottie-light-5.13.0.min.js")).toBe(true);
  });

  it("每個 tag 都有對應的 tag 頁", () => {
    expect(exists("tags/index.html")).toBe(true);
    const tags = new Set(posts.flatMap((p) => p.data.tags ?? []));
    for (const tag of tags) {
      expect(exists(`tags/${toSlug(tag)}/index.html`), `缺 /tags/${toSlug(tag)}/（tag: ${tag}）`).toBe(true);
    }
  });

  it("sitemap 收錄內容與所有 tag，並排除非索引端點", () => {
    const sitemap = read("sitemap.xml");
    expect(sitemap).toMatch(/^<\?xml version="1\.0" encoding="utf-8"\?>/);
    expect(sitemap).toContain('<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">');
    expect(sitemap).toContain("<loc>https://imfw.io/</loc>");
    expect(sitemap).toContain("<loc>https://imfw.io/about/</loc>");
    expect(sitemap).toContain("<loc>https://imfw.io/works/</loc>");
    for (const tag of new Set(posts.flatMap((post) => post.data.tags ?? []))) {
      expect(sitemap).toContain(`<loc>https://imfw.io/tags/${toSlug(tag)}/</loc>`);
    }
    expect(sitemap).not.toContain("404.html");
    expect(sitemap).not.toContain("feed.xml");
    expect(sitemap).not.toContain("llms.txt");
    expect(sitemap.trimEnd()).toMatch(/<\/urlset>$/);
  });

  it("robots 允許搜尋 crawler 並指向 sitemap，預設分享圖是 1200×630 PNG", () => {
    expect(read("robots.txt")).toBe("User-agent: OAI-SearchBot\nAllow: /\n\nUser-agent: *\nAllow: /\n\nSitemap: https://imfw.io/sitemap.xml\n");

    const image = fs.readFileSync(path.join(SITE_DIR, "assets/images/og-default.png"));
    expect(image.subarray(1, 4).toString("ascii")).toBe("PNG");
    expect(image.readUInt32BE(16)).toBe(1200);
    expect(image.readUInt32BE(20)).toBe(630);
  });

  it("markdown 圖片經 transform 輸出 responsive picture", () => {
    const migrated = [
      "posts/2026/2026-07-21-production-rootless-docker/index.html",
      "posts/2026/2026-07-21-podman-rootless-production/index.html",
    ];
    for (const file of migrated) {
      const html = read(file);
      expect(html, `${file} 缺 <picture>`).toContain("<picture>");
      expect(html).toMatch(/<source type="image\/webp" srcset="\/assets\/img\/[^"]+-300\.webp 300w, [^"]+-600\.webp 600w/);
      expect(html).toMatch(/<img [^>]*loading="lazy"/);
      expect(html).toMatch(/<img [^>]*decoding="async"/);
      expect(html).toContain('sizes="(min-width: 30em) 50vw, 100vw"');
    }
    // code fence 裡的 Go template 必須字面存活（markdownTemplateEngine: false 的回歸防線）
    expect(read(migrated[1])).toContain("CgroupsVersion");
  });

  it("輸出 HTML 沒有殘留的 nunjucks 標記", () => {
    const htmlFiles = fs.readdirSync(SITE_DIR, { recursive: true }).filter((file) => file.endsWith(".html"));
    for (const file of htmlFiles) {
      const html = read(file);
      expect(html, `${file} 殘留 {% image`).not.toContain("{% image");
      expect(html, `${file} 殘留 {% raw`).not.toContain("{% raw");
      expect(html, `${file} 殘留 {% endraw`).not.toContain("{% endraw");
    }
  });

  it("發布 IndexNow 驗證 key", () => {
    expect(read("39245e75ee9fd5fa1be891668b72c3d0.txt").trim()).toBe("39245e75ee9fd5fa1be891668b72c3d0");
  });

  it("llms.txt 收錄全部文章、作者與機器可讀摘要", () => {
    const llms = read("llms.txt");
    expect(llms).toContain("Author: FW (https://imfw.io/about/)");
    for (const post of posts) {
      expect(llms).toContain(`### ${post.data.title}`);
      expect(llms).toContain(`https://imfw.io/${postOutputPath(post).replace(/index\.html$/, "")}`);
      expect(llms).toContain("- Description:");
    }
    for (const work of works.items) {
      expect(llms).toContain(`### ${work.title}`);
      expect(llms).toContain(`- Source: ${work.primaryAction.url}`);
    }
  });
});
