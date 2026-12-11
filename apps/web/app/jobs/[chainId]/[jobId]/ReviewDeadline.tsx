import { ButtonLink } from '../../../_components/ui/Button'
import { alarmWords, reviewReminderAlarms } from '../../../../lib/review-reminder'
import { utcStamp } from '../../../../lib/time'
import { LocalTime } from './LocalTime'
import styles from './job.module.css'

const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

/** "10 minutes before and when it closes", from the same alarm list the calendar file carries. */
export function reminderSentence(reviewEndsAt: number, nowSeconds: number): string {
  const early = reviewReminderAlarms(reviewEndsAt, nowSeconds).map(alarmWords)
  if (!early.length) return 'The reminder alerts when it closes.'
  const list = early.length === 1 ? early[0] : `${early.slice(0, -1).join(', ')} and ${early[early.length - 1]}`
  return `The reminder alerts ${list} before, and when it closes.`
}

/**
 * The review deadline of a delivered job, as a calendar tile with its own Add to calendar button (Sitting B, job
 * 97/1965: the reminder link used to sit inside a sentence and was easy to miss). Reuses review.ics unchanged.
 */
export function ReviewDeadline({ chainId, jobId, reviewEndsAt, nowSeconds }: { chainId: number; jobId: string; reviewEndsAt: number; nowSeconds: number }) {
  const at = new Date(reviewEndsAt * 1000)
  return (
    <section className={styles.deadline} aria-labelledby={`deadline-${jobId}`}>
      <div className={styles.calTile} aria-hidden="true">
        <span className={styles.calMonth}>{MON[at.getUTCMonth()]}</span>
        <span className={styles.calDay}>{at.getUTCDate()}</span>
      </div>
      <div className={styles.deadlineText}>
        <h2 id={`deadline-${jobId}`} className={styles.deadlineTitle}>Review window closes</h2>
        <p className={styles.deadlineWhen}>
          <time dateTime={at.toISOString()}>{utcStamp(at)}</time>
          <LocalTime seconds={reviewEndsAt} />
        </p>
        <p className={styles.deadlineFine}>Check the delivery before then. {reminderSentence(reviewEndsAt, nowSeconds)}</p>
      </div>
      <ButtonLink href={`/jobs/${chainId}/${jobId}/review.ics`} download className={styles.deadlineBtn}>
        <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" aria-hidden="true"><rect x="2" y="3" width="12" height="11" rx="1.5" /><path d="M2 6.5h12M5.5 1.5v3M10.5 1.5v3" /></svg>
        Add to calendar
      </ButtonLink>
    </section>
  )
}
