import { Page } from './ui';

export function Placeholder({ title }: { title: string }) {
  return (
    <Page title={title}>
      <p>Coming next</p>
    </Page>
  );
}
