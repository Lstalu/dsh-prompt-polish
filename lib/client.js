// dsh-prompt-polish — 浏览器半部（DSH ModuleLoader bundle 格式）
//
// UI：输入框工具行里「完全权限」「计划」之后的一个「优化」按钮
//     （slot: conversation.input.left，kind=list，scope=session）。
// 数据通道：fetch 宿主半部的 POST /prompt-polish/optimize。
// 写回：inputActions.setDraft(text) —— 该草稿变化是一步可撤销的替换，
//       优化后用户可以直接继续编辑、继续发送。
//
// 模块 id 必须等于包名（dsh-prompt-polish）：client-modules 按包名建立 row，
// 若注册成别的 id，loader 会认为该 row 没注册而用单资源 URL 再执行一次 bundle，
// 第二次注册同一个 id 直接抛 duplicate factory registration。
window.__ModuleLoader__.load({
	id: "dsh-prompt-polish",
	factory: (require) => {
		var module = { exports: {} };
		var exports = module.exports;
		Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });
		let react = require("react");

		var ENDPOINT = "/prompt-polish/optimize";
		var STYLE_ID = "dsh-prompt-polish-style";

		function ensureStyle() {
			if (typeof document === "undefined" || document.getElementById(STYLE_ID)) return;
			var el = document.createElement("style");
			el.id = STYLE_ID;
			el.textContent = [
				".pp-btn{display:inline-flex;align-items:center;justify-content:center;gap:4px;",
				"height:26px;padding:0 7px;border:none;border-radius:6px;background:transparent;",
				"color:var(--dsw-alias-label-secondary);font:inherit;font-size:12px;line-height:26px;",
				"white-space:nowrap;cursor:pointer;transition:background .15s ease,color .15s ease,opacity .15s ease}",
				".pp-btn:hover:not(:disabled){background:var(--dsw-alias-bg-layer-2,rgba(128,128,128,.14));",
				"color:var(--dsw-alias-label-primary)}",
				".pp-btn:focus-visible{outline:2px solid var(--dsw-alias-brand-primary,#4d6bfe);outline-offset:1px}",
				".pp-btn:disabled{opacity:.4;cursor:default}",
				".pp-btn[data-state='busy']{color:var(--dsw-alias-label-primary);opacity:.85}",
				".pp-btn[data-state='busy'] .pp-icon{animation:pp-pulse 1.1s ease-in-out infinite}",
				".pp-btn[data-state='error']{color:var(--dsw-alias-state-error-primary,#e5484d)}",
				"@keyframes pp-pulse{0%,100%{opacity:.35;transform:scale(.9)}50%{opacity:1;transform:scale(1)}}",
				"@media (prefers-reduced-motion:reduce){.pp-btn[data-state='busy'] .pp-icon{animation:none;opacity:1}}",
			].join("");
			document.head.appendChild(el);
		}

		function SparkIcon() {
			return react.createElement(
				"svg",
				{
					className: "pp-icon",
					width: 14,
					height: 14,
					viewBox: "0 0 16 16",
					fill: "none",
					"aria-hidden": "true",
					style: { flex: "none" },
				},
				react.createElement("path", {
					d: "M7.15 1.85c.16-.43.78-.43.94 0l1.06 2.94c.06.17.19.3.36.36l2.94 1.06c.43.16.43.78 0 .94l-2.94 1.06a.55.55 0 0 0-.36.36L8.09 11.5c-.16.43-.78.43-.94 0L6.09 8.57a.55.55 0 0 0-.36-.36L2.79 7.15c-.43-.16-.43-.78 0-.94l2.94-1.06c.17-.06.3-.19.36-.36l1.06-2.94Z",
					fill: "currentColor",
				}),
				react.createElement("path", {
					d: "M12.35 10.15c.06-.17.3-.17.36 0l.42 1.16c.03.08.09.14.17.17l1.16.42c.17.06.17.3 0 .36l-1.16.42a.3.3 0 0 0-.17.17l-.42 1.16c-.06.17-.3.17-.36 0l-.42-1.16a.3.3 0 0 0-.17-.17l-1.16-.42c-.17-.06-.17-.3 0-.36l1.16-.42a.3.3 0 0 0 .17-.17l.42-1.16Z",
					fill: "currentColor",
					opacity: 0.7,
				})
			);
		}

		// 真正的实现：只在 useInput / inputActions 都存在时渲染，
		// 这样旧版本宿主缺 standard props 时安静地不出现，而不是抛错。
		function PromptPolishButton(props) {
			var useInput = props.useInput;
			var inputActions = props.inputActions;
			// 旧版本宿主可能没有 SessionStandardProps 的这两个成员；此时静默不渲染。
			if (typeof useInput !== "function" || !inputActions) return null;
			ensureStyle();

			var draft = useInput(function (state) { return state.draft; });
			var phase = useInput(function (state) { return state.phase; });
			var occurrences = useInput(function (state) { return state.occurrences; });

			var statePair = react.useState("idle");
			var state = statePair[0];
			var setState = statePair[1];
			var errorPair = react.useState("");
			var error = errorPair[0];
			var setError = errorPair[1];
			var timerRef = react.useRef(0);

			react.useEffect(function () {
				return function () {
					if (timerRef.current) window.clearTimeout(timerRef.current);
				};
			}, []);

			var text = typeof draft === "string" ? draft : "";
			var empty = text.trim().length === 0;
			var locked = phase !== undefined && phase !== "plain";
			var disabled = state === "busy" || empty || locked;
			var chips = Array.isArray(occurrences) ? occurrences.length : 0;

			var title;
			if (state === "busy") title = "正在优化草稿…";
			else if (state === "error") title = "优化失败：" + error;
			else if (locked) title = "当前草稿正在提交，暂时不能优化";
			else if (empty) title = "先在输入框里写下草稿，再点这里优化";
			else if (chips > 0) title = "用 AI 优化这段草稿（会移除其中的 " + chips + " 个文件/会话引用标记）";
			else title = "用 AI 优化这段草稿（保留原意，改得更清晰可执行）";

			var onClick = react.useCallback(function () {
				if (state === "busy") return;
				var source = (typeof draft === "string" ? draft : "").trim();
				if (!source) return;
				setState("busy");
				setError("");
				fetch(ENDPOINT, {
					method: "POST",
					headers: { "content-type": "application/json" },
					body: JSON.stringify({ text: source }),
				})
					.then(function (response) {
						return response
							.json()
							.catch(function () { return null; })
							.then(function (data) {
								if (!response.ok) {
									throw new Error((data && data.error) || "HTTP " + response.status);
								}
								var next = String((data && data.text) || "").trim();
								if (!next) throw new Error("模型没有返回内容，请重试");
								inputActions.setDraft(next);
								setState("idle");
							});
					})
					.catch(function (err) {
						setError(err && err.message ? err.message : String(err));
						setState("error");
						timerRef.current = window.setTimeout(function () { setState("idle"); }, 2800);
					});
			}, [draft, state, inputActions]);

			return react.createElement(
				"button",
				{
					type: "button",
					className: "pp-btn",
					"data-state": state,
					title: title,
					"aria-label": "优化提示词",
					disabled: disabled,
					onMouseDown: function (event) { event.preventDefault(); },
					onClick: onClick,
				},
				react.createElement(SparkIcon, null),
				react.createElement("span", null, state === "busy" ? "优化中" : "优化")
			);
		}

		function apply(ctx) {
			try {
				ctx.slots.inject("conversation.input.left", function () {
					try {
						return ctx.slots.register(
							{
								name: "conversation.input.left",
								id: "prompt-polish",
								// order 0 已被 dsh-files 的「文件夹」按钮占用；用负值排在它前面，
								// 视觉上紧挨「完全权限 / 计划」。
								order: -10,
							},
							PromptPolishButton
						);
					} catch (err) {
						console.warn("[prompt-polish] slot conversation.input.left unavailable, skipped:", err && err.message);
						return null;
					}
				});
			} catch (err) {
				console.warn("[prompt-polish] cannot inject conversation.input.left, skipped:", err && err.message);
			}
		}

		exports.apply = apply;
		exports.inject = ["slots"];
		return module.exports;
	},
});
