import Link from '@docusaurus/Link';
import useBaseUrl from '@docusaurus/useBaseUrl';
import Layout from '@theme/Layout';
import ThemedImage from '@theme/ThemedImage';

import styles from './index.module.css';

const description =
  'Learn how to install Idenplane, integrate authentication, and operate your deployment.';

const entries = [
  {
    title: 'Getting Started',
    description: 'Install Idenplane and configure your first instance.',
    to: '/getting-started/installation',
    iconPath: 'M12 6C9 4 6 4 3 5v14c3-1 6-1 9 1 3-2 6-2 9-1V5c-3-1-6-1-9 1z M12 6v14',
  },
  {
    title: 'SDK Guides',
    description: 'Start integrating with the JavaScript SDK.',
    to: '/guides/sdks/javascript-sdk',
    iconPath: 'M8 6l-6 6 6 6 M16 6l6 6-6 6 M14 4l-4 16',
  },
  {
    title: 'Deployment',
    description: 'Prepare a deployment for production.',
    to: '/deployment/production',
    iconPath: 'M4 4h16v6H4z M4 14h16v6H4z M7 7h.01 M7 17h.01',
  },
  {
    title: 'Security',
    description: 'Read the Idenplane threat model.',
    to: '/security/threat-model',
    iconPath: 'M6 10h12v10H6z M8 10V8a4 4 0 0 1 8 0v2 M12 14v2',
  },
  {
    title: 'Operations Runbooks',
    description: 'Plan an upgrade and rehearse a rollback.',
    to: '/operations/upgrade-and-rollback',
    iconPath: 'M4 10a8 8 0 1 1 2 8 M4 5v5h5 M12 8v4l3 2',
  },
  {
    title: 'API Reference',
    description: 'Browse REST API endpoints and authentication details.',
    to: '/api',
    iconPath: 'M6 3h8l4 4v14H6z M14 3v5h4 M9 12h6 M9 16h6',
  },
];

export default function Home(): JSX.Element {
  const lightLogo = useBaseUrl('/img/logo.svg');
  const darkLogo = useBaseUrl('/img/logo-dark.svg');

  return (
    <Layout title="Documentation" description={description}>
      <main className={styles.home}>
        <header className={styles.hero}>
          <div>
            <h1>Idenplane documentation</h1>
            <p>{description}</p>
            <div className={styles.heroActions}>
              <Link to="/quickstart" className={styles.primaryButton}>
                Quickstart <span aria-hidden="true">→</span>
              </Link>
              <Link to="/api" className={styles.secondaryButton}>
                API Reference
              </Link>
            </div>
          </div>
          <div className={styles.heroMark} aria-hidden="true">
            <ThemedImage
              alt=""
              sources={{ light: lightLogo, dark: darkLogo }}
              width={144}
              height={144}
            />
          </div>
        </header>

        <nav aria-label="Documentation topics">
          <ul className={styles.grid}>
            {entries.map(({ title, description, to, iconPath }) => (
              <li key={to}>
                <Link to={to} className={styles.card}>
                  <div className={styles.cardHeader} aria-hidden="true">
                    <svg
                      className={styles.cardIcon}
                      width="24"
                      height="24"
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth={1.5}
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    >
                      <path d={iconPath} />
                    </svg>
                    <span className={styles.cardArrow}>→</span>
                  </div>
                  <h2>{title}</h2>
                  <p>{description}</p>
                </Link>
              </li>
            ))}
          </ul>
        </nav>
      </main>
    </Layout>
  );
}
