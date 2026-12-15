import { redirect } from 'next/navigation';

/** The Review Queue is now a filter of the Inbox. */
export default function ReviewsPage() {
  redirect('/owner/decisions?view=review');
}
