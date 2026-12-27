// The error indicator above the torrent list, and the disk limit's warning.
// role=status, so a change is announced without interrupting the user.
// Hidden while there is no message.
export function StatusBanner({
  message,
  tone,
}: {
  message: string | null;
  tone?: 'warning';
}) {
  return (
    <p
      class="status-banner"
      role="status"
      data-tone={tone}
      hidden={message === null}
    >
      {message ?? ''}
    </p>
  );
}
