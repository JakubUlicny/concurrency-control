import { mount } from "@vue/test-utils";
import { expect, it } from "vitest";
import ThemeToggle from "../../components/layout/ThemeToggle.vue";

it("cycles Auto, Light, Dark and remembers the choice", async () => {
  localStorage.clear();
  const w = mount(ThemeToggle);
  expect(w.text()).toBe("Auto");
  await w.trigger("click");
  expect(w.text()).toBe("Light");
  expect(document.documentElement.dataset.theme).toBe("light");
  expect(localStorage.getItem("theme")).toBe("light");
  await w.trigger("click");
  expect(w.text()).toBe("Dark");
  expect(document.documentElement.dataset.theme).toBe("dark");
  await w.trigger("click");
  expect(w.text()).toBe("Auto");
});
