import { defineConfig, type DefaultTheme } from 'vitepress'
import fs from 'node:fs'
import path from 'node:path'
import { fileTree } from './fileTree'
import { withMermaid } from 'vitepress-plugin-mermaid'

const DOCS = path.resolve(__dirname, '..')
const BASE = '/lemon-erp-website/'
const REPO = 'https://github.com/MakeSomeFakeNews/lemon-erp'
const DEMO = 'https://erp.dqq.me'

/** 用户手册各章节：目录 → 标题，顺序即侧边栏顺序 */
const MANUAL: [string, string][] = [
  ['guide', '入门'],
  ['scm', '供应链管理'],
  ['wms', '仓库管理'],
  ['mes', '生产制造'],
  ['qms', '质量管理'],
  ['fin', '财务管理'],
  ['crm', '客户关系'],
  ['pm', '项目管理'],
  ['hr', '人力资源'],
  ['bi', '商务智能'],
  ['ai', '智能（AI）'],
  ['workflow', '流程中心'],
  ['portal', '供应商与经销商门户'],
  ['mobile', '移动作业'],
  ['miniapp', '微信小程序'],
  ['system', '系统管理'],
  ['monitor', '系统监控'],
  ['faq', '常见问题']
]

/** 开发文档各章节 */
const DEV: [string, string][] = [
  ['start', '开始'],
  ['architecture', '架构设计'],
  ['guide', '开发指南'],
  ['deploy', '部署运维']
]

/** 读取页面 frontmatter 的 order / title（没有 title 时取一级标题） */
function pageMeta(file: string) {
  const src = fs.readFileSync(file, 'utf-8')
  const fm = src.match(/^---\n([\s\S]*?)\n---/)
  const get = (k: string) => fm?.[1].match(new RegExp(`^${k}:\\s*(.+)$`, 'm'))?.[1].trim().replace(/^['"]|['"]$/g, '')
  const h1 = src.match(/^#\s+(.+)$/m)?.[1].trim()
  return { order: Number(get('order') ?? 999), title: get('title') ?? h1 ?? path.basename(file, '.md') }
}

/** 按目录生成一个侧边栏分组：index.md 排第一，其余按 frontmatter order 排序 */
function group(root: string, dir: string, text: string, collapsed: boolean): DefaultTheme.SidebarItem | null {
  const abs = path.join(DOCS, root, dir)
  if (!fs.existsSync(abs)) return null
  const items = fs.readdirSync(abs)
    .filter((f) => f.endsWith('.md'))
    .map((f) => ({ f, ...pageMeta(path.join(abs, f)) }))
    .sort((a, b) => (a.f === 'index.md' ? -1 : b.f === 'index.md' ? 1 : a.order - b.order))
    .map(({ f, title }) => ({ text: f === 'index.md' && title === text ? '概述' : title, link: `/${root}/${dir}/${f === 'index.md' ? '' : f.replace(/\.md$/, '')}` }))
  return { text, items, collapsed }
}

const sidebarOf = (root: string, sections: [string, string][]) =>
  sections.map(([dir, text], i) => group(root, dir, text, i > 0)).filter((g): g is DefaultTheme.SidebarItem => !!g)

// withMermaid：文档中的 ```mermaid 代码块渲染为流程图（只在用到的页面加载 mermaid）
export default withMermaid(defineConfig({
  lang: 'zh-CN',
  title: '柠檬ERP',
  description: '柠檬ERP（Lemon ERP）真正 100% 开源、无功能限制的 ERP 系统：进销存、生产制造 MES、仓储 WMS、质量、财务、CRM、人力 HR、项目管理与 BI，Spring Boot + Vue 3，支持 SaaS 多租户、审批流、微信小程序',
  base: BASE,
  cleanUrls: true,
  sitemap: { hostname: 'https://makesomefakenews.github.io/lemon-erp-website/' },
  lastUpdated: true,
  head: [
    ['link', { rel: 'icon', href: `${BASE}logo.svg` }],
    ['meta', { name: 'keywords', content: '柠檬ERP,Lemon ERP,开源ERP,ERP系统,ERP软件,免费ERP,进销存,生产管理,MES,WMS,仓库管理,财务软件,CRM,人力资源,HR,项目管理,BI,SaaS,多租户,审批流,微信小程序,Spring Boot,Vue3,Java,open source ERP' }],
    ['meta', { property: 'og:type', content: 'website' }],
    ['meta', { property: 'og:site_name', content: '柠檬ERP' }],
    ['meta', { property: 'og:title', content: '柠檬ERP - 真正 100% 开源的 ERP 系统' }],
    ['meta', { property: 'og:description', content: '进销存、生产制造、仓储、财务、CRM、人力、项目管理、BI 与 AI，一套系统全部打通。全部功能、全部源码开放，没有商业版、没有功能限制，Apache-2.0 免费商用。' }],
    ['meta', { property: 'og:image', content: 'https://makesomefakenews.github.io/lemon-erp-website/images/home/dashboard.jpg' }]
  ],
  markdown: { image: { lazyLoading: true }, config: (md) => fileTree(md) },
  themeConfig: {
    logo: '/logo.svg',
    nav: [
      { text: '首页', link: '/' },
      { text: '在线演示', link: DEMO },
      { text: '用户手册', link: '/manual/guide/', activeMatch: '^/manual/' },
      { text: '开发文档', link: '/dev/start/', activeMatch: '^/dev/' },
      { text: '源码', link: REPO },
      { text: '联系我们', link: '/#contact' }
    ],
    sidebar: {
      '/manual/': sidebarOf('manual', MANUAL),
      '/dev/': sidebarOf('dev', DEV)
    },
    socialLinks: [{ icon: 'github', link: REPO }],
    outline: { level: [2, 3], label: '本页目录' },
    search: {
      provider: 'local',
      options: {
        translations: {
          button: { buttonText: '搜索', buttonAriaLabel: '搜索' },
          modal: {
            noResultsText: '没有找到相关结果',
            resetButtonTitle: '清除查询',
            footer: { selectText: '选择', navigateText: '切换', closeText: '关闭' }
          }
        }
      }
    },
    editLink: { pattern: 'https://github.com/MakeSomeFakeNews/lemon-erp-website/edit/main/docs/:path', text: '在 GitHub 上编辑此页' },
    lastUpdated: { text: '最后更新' },
    docFooter: { prev: '上一页', next: '下一页' },
    darkModeSwitchLabel: '外观',
    lightModeSwitchTitle: '切换到浅色模式',
    darkModeSwitchTitle: '切换到深色模式',
    sidebarMenuLabel: '菜单',
    returnToTopLabel: '回到顶部',
    notFound: { title: '页面不存在', quote: '你访问的页面不存在或已被移动。', linkText: '返回首页' },
    footer: {
      message: '真正 100% 开源、无功能限制的 ERP · 基于 Apache-2.0 协议<br />联系我们：电话 17701123202 · 微信 ZHZYM23 · 邮箱 <a href="mailto:zmissu@163.com">zmissu@163.com</a>',
      copyright: 'Copyright © 2026 柠檬ERP'
    }
  },
  // 字体与页面一致，否则测量的文字宽度与实际不符，节点中的文字会被截掉；换行在图中用 <br/> 控制
  mermaid: {
    fontFamily: '-apple-system, BlinkMacSystemFont, "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", "Noto Sans CJK SC", sans-serif',
    flowchart: { htmlLabels: true, curve: 'basis', wrappingWidth: 480, padding: 12, nodeSpacing: 36, rankSpacing: 48 }
  }
}))
