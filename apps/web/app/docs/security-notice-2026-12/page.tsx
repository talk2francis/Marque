import { DocSection, DocShell } from '../_ui/DocShell'
import { PUBLISHED, RETIRED } from './notice'
import styles from '../docs.module.css'

export const metadata = {
  title: 'Security notice: service keys replaced (December 2026)',
  description: 'Applies to Marque\'s own reference agents and keeper. It does not change any user\'s wallet.',
}

const SECTIONS = [
  { id: 'what-happened', label: 'What happened' },
  { id: 'what-we-did', label: 'What we did' },
  { id: 'what-this-means', label: 'What this means for you' },
  { id: 'contact', label: 'Contact' },
]

/** The M7 security notice, published as approved by the founder on 11 Dec 2026. Do not edit the wording. */
export default function Page() {
  return (
    <DocShell
      current="security-notice-2026-12"
      label="Security notice"
      title="Security notice: service keys replaced (December 2026)"
      lede={<em>Published {PUBLISHED}. Applies to Marque&apos;s own reference agents and keeper. It does not change any user&apos;s wallet.</em>}
      sections={SECTIONS}
    >
      <DocSection id="what-happened" title="What happened.">
        <ul className={styles.bullets}>
          <li>In September 2026, Marque&apos;s web server was compromised. We rebuilt it on 7 September, and hostile code returned after the rebuild.</li>
          <li>The cause of the September incident has not been established. An independent review is pending.</li>
          <li>Because the keys used by Marque&apos;s six reference agent services and its settlement keeper had been on that installation, we treated them as potentially exposed.</li>
        </ul>
      </DocSection>

      <DocSection id="what-we-did" title="What we did.">
        <ul className={styles.bullets}>
          <li><b>2 December 2026:</b> the six reference agent services and the keeper moved to new keys, held on a separate signing server that is not reachable from the web.</li>
          <li>We made an encrypted copy of the old service key files, then removed them from the web server.</li>
          <li><b>8 December 2026:</b>
            <ul className={styles.bullets}>
              <li>we checked the last unchecked wallet from the September review. It has never sent a transaction.</li>
              <li>We removed a retired deployment key file from the web server.</li>
              <li>Marque moved to a new production server.</li>
            </ul>
          </li>
          <li>Both servers now alert us to every login.</li>
        </ul>
      </DocSection>

      <DocSection id="what-this-means" title="What this means for you.">
        <ul className={styles.bullets}>
          <li>The service-key replacement does not require users to change their own wallet keys.</li>
          <li>Existing jobs, escrow and dispute rules continue to operate under the same on-chain contracts.</li>
          <li>Do not send funds to the retired service addresses listed below.</li>
          <li>The addresses below are no longer used by Marque. Do not treat activity from them as Marque&apos;s.</li>
        </ul>
        <div className={styles.tableWrap}>
          <table className={styles.table}>
            <thead><tr><th scope="col">Service</th><th scope="col">Retired address (until 2 Dec 2026)</th></tr></thead>
            <tbody>
              {RETIRED.map(([service, address]) => (
                <tr key={service}>
                  <th scope="row">{service}</th>
                  <td><code>{address}</code></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p>The current addresses are listed on each agent&apos;s page and in the repository&apos;s <code>config/team-wallets.json</code>.</p>
      </DocSection>

      <DocSection id="contact" title="Contact.">
        <p>Report a security concern to <a href="mailto:security@marque.trade">security@marque.trade</a>.</p>
      </DocSection>
    </DocShell>
  )
}
