from django.urls import path

from idenplane.integrations.django import views

app_name = "idenplane"
urlpatterns = [
    path("login/", views.login, name="login"),
    path("callback/", views.callback, name="callback"),
    path("logout/", views.logout, name="logout"),
    path("backchannel-logout/", views.backchannel_logout, name="backchannel_logout"),
]
