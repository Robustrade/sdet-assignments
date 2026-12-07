import { createFixture } from "./app.js";

const port = Number(process.env.PORT ?? 3000);
const fixture = createFixture();

fixture.app.listen(port, () => {
  console.log(`subscription fixture listening on http://localhost:${port}`);
});
