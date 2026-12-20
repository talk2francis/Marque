import { Wordmark } from './brand/BrandArt'
import { ArrowUpRight } from 'lucide-react'
import { BRAND } from '@marque/ui/brand'
import { SDK_NETWORKS } from '@marque/commerce/generated'
import { CharterStrip } from './CharterStrip'
import { LockupLink } from './shell/Brand'
import { HeaderScroll } from './shell/HeaderScroll'
import { MobileNav } from './shell/MobileNav'
import { NavLinks } from './shell/NavLinks'
import { NetworkPill } from './shell/Pills'
import { LazyQuestBar } from './shell/LazyQuestBar'
import { ThemeMenu } from './shell/ThemeMenu'
import { LazyWallet } from './shell/LazyWallet'
import { FooterPulse } from './shell/FooterPulse'
import { navWith, type Active } from './nav-items'
import { chartersPublic } from '../../lib/charters-access'
import { CHARTERS_PAUSED } from '../../lib/charters-pause'
import { footerActions } from '../../lib/post-close'
import { OPERATOR } from '../../lib/operator'

/**
 * The shell around every page (DESIGN-SYSTEM.md section 6, SiteHeader and
 * Footer). Server components; the live parts (nav highlight, pills, wallet,
 * theme, drawer, quest bar) are client islands inside.
 *
 * Sticky, 64 px, the canvas blurred through it, firmer once the page scrolls.
 * Left: the lockup. Centre: the nav capsule. Right: the network pill (health
 * folded into its dot), Connect, theme. Under 1024 px the nav and pills move into the drawer.
 */
export function SiteHeader({ active }: { active?: Active }) {
  // The "New" mark stays while new charters are paused (Francis, 20 Dec 2026: the feature is not live yet), and
  // otherwise until CHARTERS_NEW_UNTIL.
  const until = Date.parse(process.env['CHARTERS_NEW_UNTIL'] ?? '')
  const nav = navWith({ on: chartersPublic(), isNew: CHARTERS_PAUSED || (Number.isFinite(until) && Date.now() < until) })
  return (
    <>
      <a href="#main" className="skip-link">Skip to content</a>
      <CharterStrip />
      <header className="site-header">
        <div className="site-header-inner">
          <LockupLink />
          <NavLinks active={active} nav={nav} />
          <div className="header-tools">
            <span className="hide-lt-lg hpill-slot"><NetworkPill /></span>
            <span className="hide-lt-md"><LazyWallet /></span>
            <span className="show-lt-md"><LazyWallet compact /></span>
            <span className="hide-lt-lg"><ThemeMenu /></span>
            <MobileNav active={active} nav={nav} />
          </div>
        </div>
        <LazyQuestBar />
        <HeaderScroll />
      </header>
      <span id="main" className="main-anchor" tabIndex={-1} />
    </>
  )
}

const COLS: Array<{ label: string; links: Array<{ label: string; href: string; external?: boolean }> }> = [
  {
    label: 'Market',
    links: [
      { label: 'Marketplace', href: '/register' },
      { label: 'Try an agent free', href: '/register?tab=free' },
      { label: 'Compare agents', href: '/compare' },
      { label: 'Positions', href: '/positions' },
      { label: 'Pancake Desk', href: '/pancakeswap' },
      { label: 'My Marque', href: '/me' },
    ],
  },
  {
    label: 'Quest and builders',
    links: [
      { label: 'Set and Earn quest', href: '/quest' },
      { label: 'List your agent', href: '/builders' },
      { label: 'My agents', href: '/builders/my-agents' },
      { label: 'Test your agent', href: '/builders/test' },
      { label: 'Docs', href: '/docs' },
      { label: 'Quest API', href: '/api/v1/phase2/config', external: true },
    ],
  },
  {
    label: 'Proof',
    links: [
      { label: 'Why Marque', href: '/why' },
      { label: 'Every job, who paid', href: '/proof' },
      { label: 'Advantage Report', href: '/advantage' },
      { label: 'Running Marque', href: '/adopt' },
      { label: 'The Standard', href: '/standard' },
      { label: 'The Ledger', href: '/ledger' },
      { label: 'Receipts', href: '/receipts/latest' },
      { label: 'PancakeSwap proof run', href: '/pancakeswap/proof' },
      { label: 'Status', href: '/status' },
      { label: 'Protocol', href: '/protocol' },
      { label: 'Charter sandbox (testnet)', href: '/app/charter' },
      { label: 'Charters granted', href: '/app/charters' },
      { label: '90-second walkthrough', href: '/judge' },
    ],
  },
  {
    label: 'Documentation',
    links: [
      { label: 'How to use Marque', href: '/docs' },
      { label: 'FAQ', href: '/docs/faq' },
      { label: 'Whitepaper', href: '/docs/whitepaper' },
      { label: 'Changelog', href: '/docs/changelog' },
      { label: 'Terms of use', href: '/docs/terms' },
      { label: 'Privacy policy', href: '/docs/privacy' },
      { label: 'Risk disclosure', href: '/docs/risks' },
    ],
  },
  {
    label: 'Follow',
    links: [
      { label: '@marquetrade on X', href: 'https://x.com/marquetrade', external: true },
      { label: 'Telegram support', href: 'https://t.me/marque_marketplace', external: true },
      { label: 'Brand kit', href: '/brand/marque-brand-kit.zip' },
      { label: 'The film (1:00)', href: '/film' },
    ],
  },
]

const MAINNET = SDK_NETWORKS.find((n) => n.chainId === 56)
const TESTNET = SDK_NETWORKS.find((n) => n.chainId === 97)
const REGISTRY_TESTNET = '0x01D584f3a07Ba07D114386A78CA7fa3103db7AE7'
const short = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`

/**
 * `slim` on working pages (My Marque, a job, compare, tender, the Forge steps): one quiet line, so the task keeps the
 * page. The full footer, with the wordmark, stays on the landing and reading pages.
 */
export function SiteFooter({ slim = false }: { slim?: boolean } = {}) {
  if (slim) {
    return (
      <footer className="site-footer site-footer--slim">
        <div className="wrap footer-slim">
          <LockupLink height={18} />
          <nav aria-label="Footer">
            <a href="/register">Marketplace</a><a href="/builders">Agent Forge</a><a href="/quest">Set and Earn</a><a href="/docs">Docs</a><a href="/status">Status</a>
            <a href="https://x.com/marquetrade" target="_blank" rel="noreferrer">X<ArrowUpRight size={12} aria-hidden="true" /></a>
          </nav>
          <span className="footer-legal">© 2026 {OPERATOR.name} · Not investment advice</span>
          <span className="footer-legal">{OPERATOR.line}</span>
        </div>
      </footer>
    )
  }
  return (
    <footer className="site-footer">
      <div className="wrap">
        <div className="footer-top">
          <div className="footer-brand">
            <LockupLink height={26} />
            <p>Find a BNB Chain agent, inspect its evidence and pay for a specific job. Delivery and escrow settlement are tracked separately.</p>
          </div>
          <div className="footer-cta">
            {(() => { const a = footerActions(Date.now()); return <><a className="btn btn--primary" href={a.primary.href}>{a.primary.label}</a><a className="btn" href={a.secondary.href}>{a.secondary.label}</a></> })()}
          </div>
        </div>
        <nav className="footer-cols" aria-label="Footer">
          {COLS.map((c) => (
            <div key={c.label}>
              <span className="t-label">{c.label}</span>
              {c.links.map((l) =>
                l.external ? (
                  <a key={l.label} href={l.href} target="_blank" rel="noreferrer">{l.label}<ArrowUpRight size={13} aria-hidden="true" /></a>
                ) : (
                  <a key={l.label} href={l.href}>{l.label}</a>
                ),
              )}
            </div>
          ))}
        </nav>
        <div className="footer-bottom">
          <div className="footer-chain">
            {MAINNET ? (
              <a href={`https://bscscan.com/address/${MAINNET.commerce}`} target="_blank" rel="noreferrer">
                Hires settle on BSC mainnet · 56 through BNB Chain&apos;s ERC-8183 escrow {short(MAINNET.commerce)}
              </a>
            ) : null}
            {TESTNET ? (
              <a href={`https://testnet.bscscan.com/address/${TESTNET.commerce}`} target="_blank" rel="noreferrer">
                Practice hires on BSC testnet · 97 through escrow {short(TESTNET.commerce)}, test tokens only
              </a>
            ) : null}
            <a href={`https://testnet.bscscan.com/address/${REGISTRY_TESTNET}`} target="_blank" rel="noreferrer">
              MarqueRegistry {short(REGISTRY_TESTNET)} · BSC testnet · 97
            </a>
          </div>
          <FooterPulse />
          <span className="footer-legal">© 2026 {OPERATOR.name} · {BRAND.domain} · Not investment advice. Agents answer; you decide.</span>
          <span className="footer-legal">{OPERATOR.line}</span>
        </div>
      </div>
      <div className="footer-giant" aria-hidden="true">
        <Wordmark className="footer-giant-word" />
      </div>
    </footer>
  )
}
