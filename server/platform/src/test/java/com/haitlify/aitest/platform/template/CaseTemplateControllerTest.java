package com.haitlify.aitest.platform.template;

import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.http.MediaType;
import org.springframework.test.context.ActiveProfiles;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.MvcResult;

@SpringBootTest
@AutoConfigureMockMvc
@ActiveProfiles("test")
class CaseTemplateControllerTest {

    @Autowired
    private MockMvc mockMvc;

    @Test
    void returnsDefaultsAndPersistsProjectInterfaceTemplate() throws Exception {
        long projectId = createProject("TPL");

        mockMvc.perform(get("/api/projects/{projectId}/case-template/interface", projectId))
            .andExpect(status().isOk())
            .andExpect(jsonPath("$.kind").value("interface"))
            .andExpect(jsonPath("$.schemaVersion").value(2))
            .andExpect(jsonPath("$.interfaceFields[0].key").value("caseId"))
            .andExpect(jsonPath("$.interfaceFields[0].label").value("用例ID"))
            .andExpect(jsonPath("$.caseTypes[0].id").value("positive"))
            .andExpect(jsonPath("$.caseTypes[0].name").value("正向"));

        mockMvc.perform(put("/api/projects/{projectId}/case-template/interface", projectId)
                .contentType(MediaType.APPLICATION_JSON)
                .content("""
                    {
                      "schemaVersion": 2,
                      "interfaceFields": [
                        {
                          "key": "caseId",
                          "label": "用例编号",
                          "type": "text",
                          "required": true,
                          "visible": true,
                          "exportable": true,
                          "aiGenerated": false
                        }
                      ],
                      "caseTypes": [
                        {
                          "id": "positive",
                          "name": "正常场景",
                          "appliesTo": "all",
                          "enabled": true
                        }
                      ]
                    }
                    """))
            .andExpect(status().isOk())
            .andExpect(jsonPath("$.interfaceFields[0].label").value("用例编号"))
            .andExpect(jsonPath("$.caseTypes[0].name").value("正常场景"))
            .andExpect(jsonPath("$.updatedAt").isNotEmpty());

        mockMvc.perform(get("/api/projects/{projectId}/case-template/interface", projectId))
            .andExpect(status().isOk())
            .andExpect(jsonPath("$.interfaceFields[0].label").value("用例编号"))
            .andExpect(jsonPath("$.caseTypes[0].name").value("正常场景"))
            .andExpect(jsonPath("$.updatedAt").isNotEmpty());
    }

    @Test
    void defaultTemplateIsPersistedSoEveryResponseCarriesAStableTimestamp() throws Exception {
        long projectId = createProject("TPLDEF");

        // 前端把「缺少有效 updatedAt」当成契约违约并永久挂起「模板配置未确认」横幅，
        // 因此首次读取（尚未保存过任何模板）也必须给出真实、可持久比较的时间戳。
        MvcResult first = mockMvc.perform(get("/api/projects/{projectId}/case-template/interface", projectId))
            .andExpect(status().isOk())
            .andExpect(jsonPath("$.updatedAt").isNotEmpty())
            .andReturn();
        String firstTimestamp = com.jayway.jsonpath.JsonPath.read(
            first.getResponse().getContentAsString(), "$.updatedAt");

        // 第二次读取必须是同一版本，而不是每次重新生成一个「新时间」。
        MvcResult second = mockMvc.perform(get("/api/projects/{projectId}/case-template/interface", projectId))
            .andExpect(status().isOk())
            .andExpect(jsonPath("$.updatedAt").value(firstTimestamp))
            .andReturn();
        org.assertj.core.api.Assertions.assertThat(
            second.getResponse().getContentAsString()).contains("caseId");
    }

    private long createProject(String code) throws Exception {
        MvcResult result = mockMvc.perform(post("/api/projects")
                .contentType(MediaType.APPLICATION_JSON)
                .content("""
                    {
                      "code": "%s",
                      "name": "%s Project",
                      "description": "template test project"
                    }
                    """.formatted(code, code)))
            .andExpect(status().isCreated())
            .andReturn();

        Number id = com.jayway.jsonpath.JsonPath.read(result.getResponse().getContentAsString(), "$.id");
        return id.longValue();
    }
}
