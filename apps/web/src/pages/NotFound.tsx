import { Link } from "react-router";

export function NotFoundPage() {
  return (
    <section className="state" aria-labelledby="nf-title">
      <h1 id="nf-title">Page not found</h1>
      <p>This address doesn't lead anywhere in Terr. Check the link, or start from the home page.</p>
      <Link className="button" to="/">
        Go to Home
      </Link>
    </section>
  );
}
