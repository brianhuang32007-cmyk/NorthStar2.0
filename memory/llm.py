"""One helper for every model call in the memory service (see SHARED CONTRACT).

    complete(tier, system, input, schema=None, feature="default") -> BaseModel | str

- The provider comes from the user's AI settings (ai_settings.py): OpenAI (default), the Claude
  subscription through `claude -p`, OpenRouter, or a local OpenAI-compatible server.
- tier "fast" / "smart" picks the route's model (OpenAI: config.OPENAI_MODEL_FAST / OPENAI_MODEL_SMART).
- schema (a pydantic model class) -> structured output; no schema -> plain text.
- In MOCK mode or when the chosen provider is not set up we raise LLMUnavailable so callers fall
  back to deterministic logic. Never parse free text for JSON when the provider can do structured output.

Input may be a plain string or a list of Responses-API content parts, e.g.
    [{"type": "input_text", "text": "..."},
     {"type": "input_image", "image_url": "data:image/png;base64,..."}]
"""
from __future__ import annotations

import logging
import re
from typing import Any, Literal

from pydantic import BaseModel

import ai_settings
import config

log = logging.getLogger("memory.llm")

Tier = Literal["fast", "smart"]


class LLMUnavailable(RuntimeError):
    """Raised when no model can be called (MOCK=1 or the chosen provider is not set up)."""


_clients: dict[str, Any] = {}


def available(feature: str = "default") -> bool:
    return not config.MOCK and ai_settings.route_ready(ai_settings.route_for(feature))[0]


def _route(feature: str) -> ai_settings.Route:
    if config.MOCK:
        raise LLMUnavailable("MOCK=1: LLM calls are disabled")
    route = ai_settings.route_for(feature)
    ok, why = ai_settings.route_ready(route)
    if not ok:
        raise LLMUnavailable(why or "AI provider is not set up")
    return route


def _client_for(route: ai_settings.Route):
    from openai import OpenAI  # imported here so MOCK mode never touches the SDK

    if route.provider == "openai":
        opts = {"api_key": config.OPENAI_API_KEY}
    else:
        opts = ai_settings.compatible_client_options(route)
    key = f"{opts.get('base_url', 'openai')}|{opts['api_key']}"
    if key not in _clients:
        _clients[key] = OpenAI(**opts)
    return _clients[key]


def _get_client():
    """The OpenAI client for the default route (kept for callers that used it directly)."""
    return _client_for(_route("default"))


def _model_for(tier: Tier, feature: str = "default") -> str:
    return ai_settings.model_for(ai_settings.route_for(feature), tier)


def _messages(system: str, user: str | list) -> list[dict[str, Any]]:
    msgs: list[dict[str, Any]] = [{"role": "system", "content": system}] if system else []
    return msgs + [{"role": "user", "content": user}]


def _text_of(user: str | list) -> str:
    if isinstance(user, str):
        return user
    return "\n\n".join(p.get("text", "") for p in user if p.get("type") == "input_text")


def _images_of(user: str | list) -> list[str]:
    if isinstance(user, str):
        return []
    return [p["image_url"] for p in user if p.get("type") == "input_image" and p.get("image_url")]


def _chat_content(user: str | list) -> str | list:
    """Responses-API parts -> Chat Completions parts (for OpenRouter / local servers)."""
    if isinstance(user, str):
        return user
    out = []
    for p in user:
        if p.get("type") == "input_image":
            out.append({"type": "image_url", "image_url": {"url": p["image_url"]}})
        else:
            out.append({"type": "text", "text": p.get("text", "")})
    return out


_URL_RE = re.compile(r"https?://[^\s)\]>\"']+")


def web_research(tier: Tier, system: str, input: str, feature: str = "default") -> tuple[str, list[dict[str, str]]]:
    """A model call that may search the web (used by discover.py / research.py).

    Returns (answer text, citations) where citations are [{"url", "title"}], deduplicated, in order.
    OpenAI: the Responses web_search tool. Claude subscription: Claude Code's WebSearch/WebFetch tools.
    Raises on any failure (including providers without web search); the caller falls back to complete().
    """
    route = _route(feature)
    model = _model_for(tier, feature)
    cli = ai_settings.cli_for(route)
    if cli:
        text, _ = ai_settings.claude_call(
            system + "\n\nSearch the web for current information. Cite every source with its full URL.",
            input, model=model, tools=["WebSearch", "WebFetch"], cli=cli)
        seen: list[str] = []
        for url in _URL_RE.findall(text):
            url = url.rstrip(".,;")
            if url not in seen:
                seen.append(url)
        return text, [{"url": u, "title": ""} for u in seen]
    if route.provider != "openai":
        raise LLMUnavailable(f"{route.provider} has no built-in web search")
    client = _client_for(route)
    response = client.responses.create(
        model=model,
        input=_messages(system, input),
        tools=[{"type": "web_search"}],
    )
    citations: list[dict[str, str]] = []
    seen_urls: set[str] = set()
    for item in getattr(response, "output", None) or []:
        for part in getattr(item, "content", None) or []:
            for ann in getattr(part, "annotations", None) or []:
                url = getattr(ann, "url", None)
                if getattr(ann, "type", "") == "url_citation" and url and url not in seen_urls:
                    seen_urls.add(url)
                    citations.append({"url": url, "title": getattr(ann, "title", "") or ""})
    return response.output_text or "", citations


def complete(
    tier: Tier,
    system: str,
    input: str | list,
    schema: type[BaseModel] | None = None,
    feature: str = "default",
    sampling: dict | None = None,
) -> BaseModel | str:
    """Call the model. Returns a parsed `schema` instance, or the output text.

    sampling (temperature, top_p, top_k, max_tokens) applies to OpenRouter / local servers; hosted
    OpenAI models and the Claude CLI use their own defaults.
    """
    route = _route(feature)
    model = _model_for(tier, feature)

    cli = ai_settings.cli_for(route)
    if cli:
        text, structured = ai_settings.claude_call(
            system or "Follow the instructions in the message exactly.", _text_of(input), model=model, images=_images_of(input),
            json_schema=schema.model_json_schema() if schema else None, cli=cli)
        if schema is None:
            return text
        return schema.model_validate(structured if structured is not None else ai_settings.extract_json(text))

    client = _client_for(route)
    if route.provider in ("openrouter", "local"):
        content = _chat_content(input)
        if schema is None:
            extra: dict[str, Any] = {}
            if sampling:
                extra = {k: v for k, v in sampling.items() if k in ("temperature", "top_p", "max_tokens")}
                if "top_k" in sampling:
                    extra["extra_body"] = {"top_k": sampling["top_k"]}
            res = client.chat.completions.create(model=model, messages=_messages(system, content), **extra)
            return res.choices[0].message.content or ""
        try:
            res = client.chat.completions.parse(model=model, messages=_messages(system, content), response_format=schema)
            parsed = res.choices[0].message.parsed
            if parsed is not None:
                return parsed
        except Exception as exc:  # some local servers reject json_schema
            log.debug("structured output unsupported by %s: %s", route.provider, exc)
        import json

        res = client.chat.completions.create(model=model, messages=_messages(
            system + "\n\nReply with only a JSON object matching this JSON Schema:\n"
            + json.dumps(schema.model_json_schema()), content))
        return schema.model_validate(ai_settings.extract_json(res.choices[0].message.content or ""))

    if schema is not None:
        response = client.responses.parse(
            model=model,
            input=_messages(system, input),
            text_format=schema,
        )
        parsed = response.output_parsed
        if parsed is None:
            raise RuntimeError("model returned no parsed output (refusal or empty)")
        return parsed
    response = client.responses.create(model=model, input=_messages(system, input))
    return response.output_text
