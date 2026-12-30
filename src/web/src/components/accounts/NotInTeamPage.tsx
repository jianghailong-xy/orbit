import { useEffect } from 'react';
import { finishBoot } from '../BootGate';
import { AppRoot } from '../ui/AppRoot';
import { LinkButton } from '../ui/Button';
import { Result } from '../ui/Result';

/** An address in a team this person is not in, or is not in any more. Drawn outside every account: there is none to be in. */
export function NotInTeamPage({ slug }: { slug: string }) {
  useEffect(() => finishBoot(), []);
  return (
    <AppRoot>
      <Result
        status="404"
        title="You are not in this team"
        subTitle={`Nothing in “${slug}” can be opened from your account. Ask one of its owners or admins to invite you.`}
        extra={<LinkButton variant="primary" href="/">Go home</LinkButton>}
      />
    </AppRoot>
  );
}
