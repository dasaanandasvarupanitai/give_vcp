import { redirect } from "next/navigation";

// No landing page exists: localhost:3000 IS the host dashboard. Students and
// guests only ever arrive through class links (/join?batch=… or /room/…).
export default function Home() {
  redirect("/admin");
}
