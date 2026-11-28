import { redirect } from "next/navigation";
import { getSessionUser } from "@/lib/auth";
import { puedeAccederCierre } from "@/lib/access-control";
import PayJoyFortySixtyWorkspace from "../_components/payjoy-40-60-workspace";

export default async function PayJoyFortySixtyPage() {
  const user = await getSessionUser();

  if (!user) {
    redirect("/");
  }

  if (!["ADMIN", "AUDITOR"].includes(String(user.rolNombre || "").toUpperCase())) {
    redirect("/dashboard");
  }

  return (
    <PayJoyFortySixtyWorkspace
      puedeVerCierre={puedeAccederCierre(user)}
      puedeEliminar={String(user.rolNombre || "").toUpperCase() === "ADMIN"}
      user={{
        id: user.id,
        perfilId: user.perfilId,
        nombre: user.nombre,
        usuario: user.usuario,
        rolNombre: user.rolNombre,
        sedeNombre: user.sedeNombre,
      }}
    />
  );
}
