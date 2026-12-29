import type { ReactNode } from 'react';
import type { ServiceView } from '../../api';
import './Apps.css';

/** One row of a bordered list: a title, what there is to say about it, and at its end a value or a button. */
export function Fact({ title, detail, children, ...data }: {
  title: ReactNode; detail?: ReactNode; children?: ReactNode; 'data-folder'?: string;
}) {
  return (
    <div className="app-fact" {...data}>
      <div className="app-fact-main">
        <div className="app-fact-title">{title}</div>
        {detail != null && <div className="service-drawer-muted">{detail}</div>}
      </div>
      {children}
    </div>
  );
}

/** The folders the app sees that are not its database's. */
export function filePaths(service: ServiceView): string[] {
  const databases = service.components.filter(({ preset }) => preset).map(({ name }) => name);
  return service.folders.filter(({ mounted, component }) => mounted && !databases.includes(component)).map(({ path }) => path);
}
