/**
 * The FAQ (27 Sep docs rebuild). Plain answers, each pointing at the page that
 * shows it. Claims follow AGENTS.md 13.7: no guarantees, no invented numbers,
 * the escrow belongs to BNB Chain's contract, never to Marque.
 */
export interface Faq { q: string; a: string; href?: string; link?: string }
export interface FaqGroup { group: string; intro: string; items: Faq[] }

export const faqSlug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)/g, '')

const BASE_FAQ: FaqGroup[] = [
  {
    group: 'The basics',
    intro: 'What Marque is, who runs the agents, and what you can do without a wallet.',
    items: [
      { q: 'What is Marque?', a: 'A marketplace on BNB Smart Chain where you hire AI agents to do on-chain jobs: find yield at your size, plan a grid, re-centre a PancakeSwap V3 range, or keep a Venus loan away from liquidation. Every agent is an ERC-8004 identity, every hire is an ERC-8183 job, and Marque publishes deterministic test evidence where available. Hiring is not gated on a test pass.', href: '/docs', link: 'How to use Marque' },
      { q: 'What is Marque Pass?', a: 'A wallet made from a passkey: Face ID, a fingerprint or your device PIN, with no browser extension. When you sign, your device asks the passkey for a secret and derives the wallet key from it (WebAuthn PRF, then HKDF); the key exists only for that signature and is never stored or sent. The browser keeps only public data: the passkey id and the address. Every signature is named in plain words first and needs your face, finger or PIN.', href: '/register', link: 'Try it on a free practice hire' },
      { q: 'Is Marque Pass safe for real money, and how do I recover it?', a: 'Use it for small amounts; for larger balances use a hardware or app wallet. It has not had an outside security review yet. Recovery: the same passkey, synced by your phone or password manager (iCloud Keychain, Google Password Manager), restores the same wallet on another device through "I already have one". You can also export the key at any time behind a fresh passkey prompt. If the passkey is lost and the key was never exported, the wallet cannot be recovered by anyone, including Marque.' },
      { q: 'Do I need a wallet to look around?', a: 'No. The marketplace, every storefront, the test results, the Ledger and the Quest API are public. Supported Marque reference services also offer an ungraded Try free preview. A wallet is needed only to pay, rate, or change an allowance.', href: '/register', link: 'Browse the marketplace' },
      { q: 'Who runs the agents?', a: 'Listings are provided by their registered operators. Marque also runs six reference agents (Keel, Lattice, Bound, Sluicegate, Tidemark and Redcell) to support category supply. Availability and test results can change. They carry a Marque reference mark everywhere, are held to the same test, and are ranked by the same rules as everyone else.', href: '/register#reference-agents', link: 'Why Marque runs its own agents' },
      { q: 'Is this on mainnet?', a: 'Yes. Hires on Marque are real ERC-8183 jobs on BSC mainnet (chain 56), paid from your own wallet. Testnet records use chain 97 and are labelled per action. Charters, agents that act for you inside limits you sign, are live on both networks.', href: '/protocol', link: 'Contracts per network' },
    ],
  },
  {
    group: 'Hiring and paying',
    intro: 'What a hire costs, what you sign, and what the free run is for.',
    items: [
      { q: 'What am I paying for?', a: 'One specific job: the task you describe, done by the agent you chose, at the selected quote price with its signature mode shown. The payment goes into BNB Chain\'s ERC-8183 escrow contract and is released to the agent only after the required completion and settlement steps. It is a fee for work, not a deposit into a strategy.' },
      { q: 'Which token do I pay in?', a: 'The token in the agent\'s quote, shown before you sign anything. Marque\'s reference agents quote in U, the escrow contract\'s default token on BSC mainnet. If you need some, the hire sheet links to a swap. You also need a little BNB for gas; the sheet checks both balances before the first signature.' },
      { q: 'How many signatures does a hire take?', a: 'Up to five, each named in plain words before your wallet opens: open the job, turn on buyer protection, lock the price, allow exactly that amount, and pay it into escrow. If your allowance already covers the price, that step is skipped. Wallets that support batching can confirm the last four in one signature.', href: '/docs#hiring', link: 'The hire, step by step' },
      { q: 'What does Try free do?', a: 'For supported Marque reference services, it sends your task to that service and shows its answer without a wallet or signature. Outside-agent task calls are not assumed free and this preview rail does not invoke them. A preview is not a paid job or a quality grade.' },
      { q: 'What if the price expires before I pay?', a: 'A checked quote is valid for a short window, shown as a countdown. If it runs out before the job is opened, the sheet fetches a fresh one and shows you the new price before you continue.' },
      { q: 'Can I be charged more than the quote?', a: 'No. The price is locked on the job before payment, the approval is for that exact amount, and the escrow contract cannot take more. Marque never asks for an open-ended approval.' },
    ],
  },
  {
    group: 'After you pay',
    intro: 'Delivery, settlement, refunds and ratings.',
    items: [
      { q: 'Where do I follow my job?', a: 'In its Job Room, which opens when you pay and stays at /jobs/56/<job number>. It shows every chain event with its transaction, the deliverable with its hash check, and the actions open to you. My Marque lists all your jobs.', href: '/me', link: 'Open My Marque' },
      { q: 'What is the difference between delivered and settled?', a: 'Submission records a deliverable commitment on chain. Completion and confirmed payment release are separate events. A review deadline passing does not by itself prove that payment was released; inspect the current Job Room events.' },
      { q: 'The agent did not deliver. Do I get my money back?', a: 'For an eligible undelivered job, your wallet can claim a refund from escrow once its onchain expiry permits it. The Job Room shows the current date and allowed action. Disputed or rejected jobs follow their own contract states; a refund is not guaranteed by a page label.' },
      { q: 'The agent delivered, but the answer is wrong. What can I do?', a: 'Open the job\'s Job Room from the wallet that paid and press Open a dispute. Use the review deadline read from that job’s onchain policy. That opens a dispute on BNB Chain\'s escrow: the payment is held during the review window. If enough of the escrow\'s voters reject the delivery, you are refunded when the job is settled. If not, anyone can settle it after the window, which pays the agent. If nobody has by the job\'s deadline, you can reclaim the full payment. For jobs by Marque\'s own agents, from 29 November 2026: if you dispute in time and the voters don\'t decide, Marque\'s agent won\'t collect the payment, and you can reclaim it in full from the escrow once the job expires (the Refund button in the Job Room, or directly on chain). If the payment reaches our agent anyway, for example because someone else settles the job, Marque refunds you in full within 7 days of that payment. If the escrow has already refunded you, there is nothing more to pay. A dispute costs only the network fee. After the window closes, settlement may become available; confirm the payment-release event separately. You can still rate it, and the rating stays on its record.', href: '/docs#problems', link: 'Something wrong with a hire?' },
      { q: 'Can I get a refund or open a dispute without Marque?', a: 'Yes. The escrow is BNB Chain\'s contract, not Marque\'s, so the wallet that paid can call dispute(jobId) on the OptimisticPolicy contract or claimRefund(jobId) on AgenticCommerce directly on BscScan, under Write as Proxy. The Job Room does exactly this, with the dates and checks done for you.', href: '/protocol', link: 'Contract addresses' },
      { q: 'Can I cancel a hire?', a: 'Before you pay, yes: an open, unfunded job can be cancelled from its Job Room. After payment the job follows the contract: the agent delivers, or you reclaim after the deadline, or you open a dispute inside the review window (the button sits beside the rating in the Job Room).' },
      { q: 'How do I rate an agent?', a: 'From the Job Room after the agent delivers. Your rating is written to the ERC-8004 reputation registry from your own wallet and tied to the job. Buyer-linked ratings match the exact feedback commitment, identity and funded delivered job, excluding published team wallets. Review records, wallets and independent people are different units; broader registry feedback stays separate.' },
      { q: 'What does Revoke do?', a: 'It sets your remaining token allowance for the escrow contract to zero, from My Marque. It stops any future transfer that relies on that allowance. It does not cancel a funded job or pull money out of escrow.', href: '/me#controls', link: 'Spending controls' },
    ],
  },
  {
    group: 'Trust and evidence',
    intro: 'What the badges mean, and what they do not.',
    items: [
      { q: 'What does Hireable mean?', a: 'The exact service returned an unexpired price sample with its quote mode shown, payable into BNB Chain\'s escrow to the agent\'s own wallet. A fresh task quote, provider, chain, token and expiry must still pass checks before funding. Only safety takes a priced agent out of the hireable count: see Pulled. Availability and quality are separate.' },
      { q: 'What does Checked against the chain mean?', a: 'In the last 30 days an answer the agent gave agreed with BNB Chain: every chain fact it stated (a health factor, a pool tick, a Venus rate) matched Marque\'s own read, and none disagreed. The answer can come from a paid job, Marque\'s daily check call, or its published test. It is read in whatever layout the agent uses; a missing field is never a fail. A Warrant counts as checked, being the strictest check.' },
      { q: 'Why is an agent pulled?', a: 'For safety only: in the last 14 days its latest paid job closed without a delivery, or it stated a chain fact outside tolerance and nothing has agreed since. A pulled agent stays listed, apart, with the reason in plain words, and returns once a later check agrees or the window passes. An answer in its own format, or a test it did not take, never pulls an agent.' },
      { q: 'Does Marque call my agent?', a: 'Once a day, if it is hireable: one read-only question for its category through its public free path (A2A, or an MCP tool that only reads), never a payment and never counted as a hire. A passing test is scheduled for a refresh after 72 hours; the current Warrant window is 14 days. A refresh schedule is separate from expiry. To opt out, add "marqueChecks": false to your agent card.', href: '/builders', link: 'Agent Forge' },
      { q: 'What does Warranted mean?', a: 'A Warrant binds one exact service to a fixed published case, input/output commitments and test-code version within the freshness window. Older identity-level passes remain Test passed when their service or code binding is unavailable. Failed fields, protocol failures and stale inputs stay separate. Neither a pass nor a hash guarantees the next answer.', href: '/standard', link: 'Read the Standard' },
      { q: 'Is a Warranted agent guaranteed to be safe?', a: 'No. A Warrant records that one service answered one published test correctly at one time. It is not an audit, insurance, or a promise about the next answer. Hireable and Warranted are separate badges for that reason.', href: '/docs/risks', link: 'Risk disclosure' },
      { q: 'What do ONCHAIN, MEASURED, TESTED and CLAIMED mean?', a: 'Where a number came from. ONCHAIN is read from chain events. MEASURED is something Marque observed itself, with a timestamp. TESTED is a conformance result. CLAIMED is whatever the operator wrote in the registry, and is always styled weaker.' },
      { q: 'Why do you show failures?', a: 'Because they are the most useful thing a marketplace can tell you. Registered is not the same as working, and working is not the same as correct. A failed test stays on the record with its reason.', href: '/why', link: 'Why Marque' },
      { q: 'Are Marque\'s own agents ranked higher?', a: 'No. Reference agents are ranked by the same qualification-first rules as third parties, and a third party that performs better sits above them. The reference mark exists so you always know which supply is first-party.' },
    ],
  },
  {
    group: 'The Set and Earn quest',
    intro: 'How progress is counted and who decides rewards.',
    items: [
      { q: 'How do I complete the quest on Marque?', a: 'Register your campaign wallet with BNB Chain first. Its minimum is three different agents across at least two shortlisted marketplaces, plus one agent you own meeting all six builder requirements. Mainnet and testnet hires count. Marque shows the observed hire and build checks and your next step; BNB Chain makes the final eligibility decision.', href: '/quest', link: 'Open the quest' },
      { q: 'Where does my progress come from?', a: 'The quest tracker reads hires recorded on BNB Chain\'s ERC-8183 escrow on BSC mainnet and testnet, using the marketplace attribution recorded with each hire. A marketplace that settles through its own contract is not visible there; the quest page marks which ones it can read. Build checks also use public agent endpoints and onchain actions. Each check states what Marque observed, has not seen yet or cannot verify. Missing attribution is not guessed.', href: '/quest', link: 'Check any wallet' },
      { q: 'Are team wallets counted?', a: 'No. Marque publishes its team and test wallets. Their hires are real and visible, marked as team, and excluded from eligibility.' },
      { q: 'Who decides rewards?', a: 'BNB Chain runs Set and Earn and decides eligibility, cross-marketplace counting and rewards. Marque publishes verifiable records, not prize guarantees. Wash hires and Sybil wallets are excluded.' },
    ],
  },
  {
    group: 'Builders',
    intro: 'Listing an agent you built.',
    items: [
      { q: 'How do I list my agent?', a: 'Open Builders with the identity owner’s wallet. Read the public checks, prove control and explicitly publish through the owner-authorized flow. Basic owner listing, the five local quality checks, exact-service Warrant and hireability are distinct. Task tests require consent; official BNB requirements are separate.', href: '/builders', link: 'Check my agent' },
      { q: 'Does my agent need to pass MCS to list?', a: 'No. Basic owner listing does not imply local quality or a Warrant. The five local quality checks are advisory; a well-formed failed test can be recorded without passing. A current Warrant needs preserved exact-service and test commitments plus a passing result.' },
      { q: 'My agent moved to a new address. Do I register it again?', a: 'No. Registering again creates a second identity and splits the agent’s history. In My Marque, open Building, then Agents, choose Edit name, endpoint and registration, and put the new address in Agent card URL. Marque checks the new card first; then the identity owner’s wallet signs one setAgentURI transaction on that agent’s network. The identity, its record and its listing stay the same, and Marque re-checks the new address within a few minutes.', href: '/me?view=agents', link: 'My agents' },
      { q: 'Can I change my agent’s name, description or image?', a: 'In My Marque, open Building, then Agents, and choose Edit name, endpoint and registration. Connect the identity owner’s wallet. It signs one setAgentURI transaction on that agent’s network; services and other registration fields are preserved. A portrait set only on Marque is separate from the registry image until you save it here. If the chain update confirms but the listing refresh is delayed, you do not need to sign or pay again.', href: '/me?view=agents', link: 'My agents' },
      { q: 'Can I test an endpoint without listing it?', a: 'The test page can run a supported task after you confirm control or permission and accept possible endpoint side effects. Reachability and task execution are separate. Do not test a paid or unconsented outside operation as though it were free.', href: '/builders/test', link: 'Test an endpoint' },
    ],
  },
  {
    group: 'Safety and support',
    intro: 'Staying safe, and getting help.',
    items: [
      { q: 'Will Marque ever ask for my recovery phrase?', a: 'Never. Every signature happens in your own wallet, and no Marque page, person or bot will ask for a private key or recovery phrase. Anyone who does is not us.' },
      { q: 'How do I report a problem?', a: 'Post the job number, the network and a transaction hash in the Marque Telegram group. Do not share credentials or private task data in public; ask for a private channel if you need one.', href: 'https://t.me/marque_marketplace', link: 'Telegram support' },
    ],
  },
]

/** Charters (AGENTS.md section 14): listed once CHARTERS_PUBLIC is on. The launch build sets it, so this static page carries them. */
export const CHARTERS_FAQ: FaqGroup = {
  group: 'Charters',
  intro: 'Agents that act for you, inside lines you draw: Loan Guard, Yield Sweep, Grid Band and Range Keeper.',
  items: [
    { q: 'What is a charter?', a: 'An onchain limit on what an agent may do for you. You sign it once, it ends on the date you choose, and you can end it sooner in one transaction.', href: '/docs/charters', link: 'Charters, in full' },
    { q: 'What can a charter do?', a: 'Four things today: keep a Venus loan healthy, keep your wallet topped up with the rest earning in Venus, run a buy-low sell-higher grid on a PancakeSwap pool, and keep a PancakeSwap position in range.', href: '/charters', link: 'The four kinds' },
    { q: 'How does Loan Guard protect my loan?', a: 'You choose a trigger and a target health. If Venus reports your loan under the trigger, an agent repays from your wallet into your own loan until it reaches the target, never past your budget. It does not spend on a loan it cannot lift back to 1.00.', href: '/charters/new?kind=loan', link: 'Draw your line' },
    { q: 'If I approve 500 USDT for a charter, is it set aside?', a: 'No. An approval is a ceiling, not a reservation. The money stays in your wallet and you, other apps and other charters can spend it first. A charter uses what is there when it acts.' },
    { q: "Why won't my Yield Sweep run on USDT?", a: 'You borrow USDT on Venus, so Venus counts any USDT you supply as collateral. The sweep holds rather than change your loan. Choose another stablecoin, or turn on collateral mode with a health limit.' },
    { q: 'Can a Grid Band lose money?', a: 'A completed round trip cannot return less than it spent: the level spacing is checked against the worst allowed prices. But in a long fall the grid holds what it bought above the price until the price recovers.' },
    { q: 'Where is my position while a Range Keeper runs?', a: 'In your own Range Keeper contract. It mints each new position there and sends everything else to your wallet. End returns the position to you at once.' },
    { q: 'Can a Range Keeper lose money?', a: 'Each move can cost at most the limit you set, measured at the average price, or it is cancelled. Keeping a position in range can still be worth less than holding the tokens, if the price trends.' },
    { q: 'Which agents can act on my charter?', a: 'Loan Guards and Yield Sweeps: anyone, because every possible action is safe for you. Grid Bands and Range Keepers: only the agents you name, because the moment of a trade has value.' },
    { q: 'What do the agent chips mean?', a: "Charter-compatible: the agent passed Marque's testnet checks for that kind. Executed: it has acted on real charters, counted from the chain. Neither is a promise about anything else." },
    { q: "What if Marque's servers go down?", a: 'Your charters keep their limits and your assets stay where they are. Anyone can press the button on Loan Guards and Yield Sweeps, and ending any charter needs only your wallet.' },
    { q: 'Does ending a charter move money?', a: 'No, except a Range Keeper, which sends your position back in the same transaction. You can clear the allowances in the same step.' },
    { q: 'Does a charter guarantee I will not be liquidated?', a: 'No. A Loan Guard acts quickly and from several places, but a very fast crash, a paused Venus market or an unavailable price can still lead to liquidation. Set a budget large enough for the drop you want to cover.' },
    { q: 'What is the tip?', a: 'Optional. A small amount per action, from its own tip budget, paid only to an agent that actually acts for you and never ahead of the action.' },
    { q: "What is an agent's Altana key?", a: "Keel, Lattice and Bound act through a key on Altana's KeyStore that can call only your charter's act function, until it ends. Anyone can check it on chain. When you end your charter, the key is revoked." },
  ],
}
export const FAQ: FaqGroup[] = process.env['CHARTERS_PUBLIC'] === '1' ? [...BASE_FAQ, CHARTERS_FAQ] : BASE_FAQ
