import { FORUM_ADDRESS } from './config';
import narrowDiagram from './assets/authentication-narrow.png';
import wideDiagram from './assets/authentication-wide.png';

// Drawn from diagrams/authentication.mmd by diagrams/build.sh, at twice the
// size shown. Phones get the top to bottom layout, where a wide one would be unreadable.
function Diagram({ label }: { label: string }) {
  return (
    <picture className="diagram">
      <source media="(max-width: 600px)" srcSet={narrowDiagram} width={432} height={608} />
      <img src={wideDiagram} alt={label} width={784} height={169} />
    </picture>
  );
}

export function AuthenticationPage() {
  return (
    <main className="authentication">
      <section className="group">
        <h2>How you can check who sent a statement</h2>
        <p>Every statement here is an email. You don't have to trust this forum: anyone can check who sent it.</p>

        <Diagram
          label="An organisation sends an email, signed by its mail server, to the forum. The forum passes on the same email with its signature. Anyone can check that signature with the public key the organisation publishes in DNS."
        />

        <ol className="steps">
          <li>
            <strong>Signed when sent.</strong> The organisation's mail server signs each email it sends, a standard
            practice called DKIM, and publishes the matching public key under its domain.
          </li>
          <li>
            <strong>Passed on unchanged.</strong> Emails to <strong>{FORUM_ADDRESS}</strong> are kept with their
            signatures, and shown here when they contain a statement in the forum's format.
          </li>
          <li>
            <strong>Checked by anyone.</strong> Your browser checks each signature against the published key. Official
            websites and lists show which domain belongs to which organisation. Click the domain on a post for the
            proof and the raw email.
          </li>
        </ol>
      </section>
    </main>
  );
}
