package dev.keeparr.android.data

import kotlinx.serialization.Serializable
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonObject
import org.json.JSONArray
import org.json.JSONObject

@Serializable
private data class MutationEnvelope(val mutations: List<JsonObject>, val includeSnapshot: Boolean? = null)

object NativeProtocol {
    private val json = Json {
        ignoreUnknownKeys = true
        encodeDefaults = true
        explicitNulls = false
    }

    /** The envelope is typed while each raw JSON payload keeps arbitrary extension fields. */
    fun mutationBatch(mutations: List<JSONObject>, includeSnapshot: Boolean? = null): JSONObject {
        val payloads = mutations.map { json.parseToJsonElement(it.toString()).jsonObject }
        return JSONObject(json.encodeToString(MutationEnvelope(payloads, includeSnapshot)))
    }

    fun mutationBatch(mutations: JSONArray, includeSnapshot: Boolean? = null): JSONObject = mutationBatch(mutations.objects(), includeSnapshot)

    /**
     * The names of the other people in a note, from a `presence-update`. The server lists everyone who joined,
     * the current user included; like the web, that entry is dropped so opening a note never reports yourself.
     */
    fun activeEditors(message: JSONObject, selfId: Long): List<String> =
        message.optJSONArray("activeEditors")?.objects().orEmpty()
            .filter { it.optLong("id") != selfId }
            .map { it.text("displayName").ifBlank { it.text("username") } }
}
