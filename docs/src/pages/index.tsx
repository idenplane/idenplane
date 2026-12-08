import Link from '@docusaurus/Link';
import Layout from '@theme/Layout';

import styles from './index.module.css';

const description =
  'Learn how to install Idenplane, integrate authentication, and operate your deployment.';

const entries = [
  {
    title: 'Quickstart',
    description: 'Start with Docker Compose.',
    to: '/quickstart',
    iconPath: 'M4 5h16v14H4z M7 9l3 3-3 3 M12 15h5',
  },
  {
    title: 'Installation & deployment',
    description: 'Prepare for production.',
    to: '/deployment/production',
    iconPath: 'M4 4h16v6H4z M4 14h16v6H4z M7 7h.01 M7 17h.01',
  },
  {
    title: 'SDKs',
    description: 'Use the JavaScript SDK.',
    to: '/guides/sdks/javascript-sdk',
    iconPath: 'M8 6l-6 6 6 6 M16 6l6 6-6 6 M14 4l-4 16',
  },
  {
    title: 'API reference',
    description: 'Browse REST API endpoints.',
    to: '/api',
    iconPath: 'M6 3h8l4 4v14H6z M14 3v5h4 M9 12h6 M9 16h6',
  },
  {
    title: 'Guides',
    description: 'Set up authentication flows.',
    to: '/guides/authentication',
    iconPath: 'M12 6C9 4 6 4 3 5v14c3-1 6-1 9 1 3-2 6-2 9-1V5c-3-1-6-1-9 1z M12 6v14',
  },
  {
    title: 'Security',
    description: 'Read the Idenplane threat model.',
    to: '/security/threat-model',
    iconPath: 'M6 10h12v10H6z M8 10V8a4 4 0 0 1 8 0v2 M12 14v2',
  },
];

export default function Home(): JSX.Element {
  return (
    <Layout title="Documentation" description={description}>
      <main className={styles.home}>
        <header className={styles.hero}>
          <h1>Idenplane documentation</h1>
          <p>{description}</p>
          <div className={styles.heroActions}>
            <Link to="/quickstart" className={styles.primaryButton}>
              Quickstart
            </Link>
            <Link to="/getting-started/installation">Installation</Link>
          </div>
        </header>

        <nav aria-label="Documentation topics">
          <ul className={styles.grid}>
            {entries.map(({ title, description, to, iconPath }) => (
              <li key={to}>
                <Link to={to} className={styles.card}>
                  <h2 className={styles.cardTitle}>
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
                      aria-hidden="true"
                    >
                      <path d={iconPath} />
                    </svg>
                    {title}
                  </h2>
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
